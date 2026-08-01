// Interaction benchmark harness.
//
// The page-fetch benchmark (../run.mjs) measures navigate->extract. THIS
// harness measures whether steer can actually OPERATE real web components the
// way a browser can: fill inputs, click buttons, toggle checkboxes, choose
// dropdown options, move sliders, drag-and-drop, open modals/tabs/accordions,
// trigger infinite scroll, etc.
//
// For every task we run the SAME action sequence on the engines:
//   - chromium (headless, via Playwright) — the GROUND TRUTH (what a browser
//     can do). A task is only counted if chromium passes it.
//   - steer (native engine, via its REST /sessions + /interact + /evaluate) —
//     the engine under test.
//   - lightpanda (optional, --engines chromium,steer,lightpanda) — driven by
//     the SAME playwright-core action code as chromium, but over CDP against
//     Lightpanda's serve daemon, so pass/fail differences reflect the
//     browser, not the driver.
// A task PASSES on an engine if, after the actions, an assertion evaluated in
// that engine's DOM matches the task's expected value. We report per-category
// per-engine success rates plus action latency and peak RSS.
//
// Local component pages under ./pages are served over http so assertions are
// deterministic (real sites rot and gate on anti-bot); tasks may also point at
// real URLs for realism. See ./SPEC.md for the task schema.
//
// Usage:
//   node harness.mjs [--only cat1,cat2] [--task id1,id2] [--engines steer,chromium]
//                    [--steer-port 8990] [--page-port 8991] [--out results/interaction.json]
//                    [--chrome /path/to/Chrome] [--keep-open] [--keep-sessions]

import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import { startAsyncSampler, pidsOnPort, pidsMatchingCmd, median, round } from "../metrics.mjs";
import { ALL_TASKS } from "./tasks/index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
// STEER_BIN env override lets a worktree reuse an already-built binary from
// another checkout instead of rebuilding the (fat-LTO, multi-minute) engine.
const STEER_BIN = process.env.STEER_BIN || join(REPO, "native", "target", "release", "steer");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const flag = (n) => process.argv.includes(`--${n}`);

const STEER_PORT = Number(arg("steer-port", "8990"));
const PAGE_PORT = Number(arg("page-port", "8991"));
const LIGHTPANDA_PORT = Number(arg("lightpanda-port", "9331"));
const OUT = arg("out", "results/interaction.json");
const CHROME = arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const ENGINES = arg("engines", "chromium,steer").split(",").map((s) => s.trim());
const ONLY = arg("only", "");
const TASK_FILTER = arg("task", "");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
};

// A local static server for ./pages so `source.local` tasks are deterministic.
// Adds a tiny artificial latency knob (?delayMs=) support via query is left to
// individual pages; the server itself is plain.
function startPageServer(rootDir, port) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      let p = decodeURIComponent(url.pathname);
      if (p === "/" || p === "") p = "/index.html";
      const filePath = join(rootDir, p);
      if (!filePath.startsWith(rootDir)) {
        res.writeHead(403).end("forbidden");
        return;
      }
      const body = await readFile(filePath);
      res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

function taskUrl(task) {
  if (task.source?.url) return task.source.url;
  if (task.source?.local) return `http://127.0.0.1:${PAGE_PORT}/${task.source.local.replace(/^\//, "")}`;
  throw new Error(`task ${task.id} has no source.url or source.local`);
}

// ----------------------------- steer engine -----------------------------

function steerEngine(port) {
  let proc;
  const base = `http://127.0.0.1:${port}`;
  const jpost = async (path, body, ms = 45000) => {
    const r = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    return r.json();
  };
  const health = async () => {
    try { return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })).ok; }
    catch { return false; }
  };
  return {
    name: "steer",
    async setup() {
      if (await health()) return;
      // A complete interaction sweep performs several mutation requests for
      // each of 286 tasks. The production 300/minute per-IP limit therefore
      // throttles this private benchmark server and turns unexecuted tasks
      // into false compatibility failures. Keep the production default
      // untouched while giving the hermetic harness enough headroom.
      proc = spawn(STEER_BIN, ["serve", "--host", "127.0.0.1", "--port", String(port)], {
        stdio: "ignore",
        env: {
          ...process.env,
          STEER_RATE_LIMIT_PER_MIN:
            process.env.STEER_RATE_LIMIT_PER_MIN || "2000000",
        },
      });
      for (let i = 0; i < 120 && !(await health()); i++) await sleep(200);
      if (!(await health())) throw new Error("steer daemon never became healthy");
    },
    rootPids: () => pidsOnPort(port),
    async open(url) {
      const r = await jpost("/sessions", { url, includeObservation: false }, 60000);
      const sid = r.sessionId;
      if (!sid) throw new Error(`steer open failed: ${JSON.stringify(r).slice(0, 200)}`);
      return sid;
    },
    // Translate a task action into steer's flat /interact body (see SPEC.md).
    async act(sid, a) {
      if (a.do === "eval") {
        return jpost(`/sessions/${sid}/evaluate`, { expression: a.expression });
      }
      if (a.do === "wait") {
        await sleep(a.ms ?? 300);
        // Match Playwright's waitForTimeout ordering: when it resolves, the
        // browser event loop has advanced through timers due during the wait.
        // The native wait action is a no-op input plus an observation barrier,
        // which synchronizes Steer's continuously pumped runtime before the
        // next action/assertion.
        return jpost(`/sessions/${sid}/interact`, { type: "wait" });
      }
      const body = {};
      const locator = (() => {
        for (const k of ["selector", "text", "role", "label", "testId", "href", "placeholder"]) {
          if (a[k] != null) body[k] = a[k];
        }
      })();
      locator;
      switch (a.do) {
        case "fill": body.type = "fill"; body.text = String(a.value ?? ""); break;
        case "type": body.type = "type"; body.text = String(a.value ?? ""); break;
        case "click": body.type = "click"; break;
        case "doubleClick": body.type = "double_click"; break;
        case "hover": body.type = "hover"; break;
        case "focus": body.type = "focus"; break;
        case "check": body.type = "check"; break;
        case "uncheck": body.type = "uncheck"; break;
        case "select": body.type = "select"; if (a.value != null) body.value = a.value; break;
        case "press": body.type = "press"; body.key = a.key; break;
        case "scroll": body.type = "scroll"; if (a.amount != null) body.amount = a.amount; if (a.y != null) body.y = a.y; break;
        case "drag": body.type = "drag"; body.selector = a.from; body.target = { value: a.to }; break;
        case "upload": body.type = "upload"; body.files = a.files; break;
        default: throw new Error(`unknown action.do=${a.do}`);
      }
      return jpost(`/sessions/${sid}/interact`, body);
    },
    async assertValue(sid, expression) {
      const r = await jpost(`/sessions/${sid}/evaluate`, { expression });
      return r.value ?? null;
    },
    async close(sid) {
      try { await fetch(`${base}/sessions/${sid}`, { method: "DELETE", signal: AbortSignal.timeout(5000) }); } catch {}
    },
    async teardown() {
      try { if (proc) proc.kill("SIGKILL"); } catch {}
      for (const pid of pidsOnPort(port)) { try { process.kill(pid, "SIGKILL"); } catch {} }
    },
  };
}

// ------------------- shared playwright action executor -------------------
// Used verbatim by chromium AND lightpanda so a pass/fail difference between
// them reflects the browser, never the driver.

function playwrightLoc(page, a) {
  if (a.selector != null) return page.locator(a.selector).first();
  if (a.testId != null) return page.getByTestId(a.testId).first();
  if (a.role != null) return page.getByRole(a.role, a.label ? { name: a.label } : {}).first();
  if (a.text != null) return page.getByText(a.text).first();
  if (a.label != null) return page.getByLabel(a.label).first();
  if (a.placeholder != null) return page.getByPlaceholder(a.placeholder).first();
  if (a.href != null) return page.locator(`a[href="${a.href}"]`).first();
  throw new Error("no locator on action");
}

async function playwrightAct(page, a) {
  if (a.do === "eval") return { value: await page.evaluate(a.expression) };
  if (a.do === "wait") { await page.waitForTimeout(a.ms ?? 300); return {}; }
  // `scroll` and `drag` carry their own targeting (amount / from+to), so
  // they don't resolve the generic single-element locator.
  const l = ["scroll", "drag"].includes(a.do) ? null : playwrightLoc(page, a);
  const actionOptions = { timeout: 8000 };
  switch (a.do) {
    case "fill": await l.fill(String(a.value ?? ""), actionOptions); break;
    case "type": await l.pressSequentially(String(a.value ?? ""), actionOptions); break;
    case "click": await l.click(actionOptions); break;
    case "doubleClick": await l.dblclick(actionOptions); break;
    case "hover": await l.hover(actionOptions); break;
    case "focus": await l.focus(actionOptions); break;
    case "check": await l.check(actionOptions); break;
    case "uncheck": await l.uncheck(actionOptions); break;
    case "select": await l.selectOption(a.value, actionOptions); break;
    case "press": await l.press(a.key, actionOptions); break;
    case "scroll": await page.mouse.wheel(0, a.amount ?? a.y ?? 1000); break;
    case "drag": await page.locator(a.from).first().dragTo(page.locator(a.to).first(), actionOptions); break;
    case "upload": await l.setInputFiles(a.files, actionOptions); break;
    default: throw new Error(`unknown action.do=${a.do}`);
  }
  await page.waitForTimeout(120);
  return {};
}

// --------------------------- chromium (truth) ---------------------------

function chromiumEngine(executablePath) {
  let context;
  const userDataDir = `/tmp/steer-ixn-chrome-${process.pid}-${Date.now()}`;
  const pageFor = new Map();
  return {
    name: "chromium",
    isGroundTruth: true,
    async setup() {
      const { chromium } = await import("playwright-core");
      context = await chromium.launchPersistentContext(userDataDir, {
        headless: true,
        executablePath,
        viewport: { width: 1280, height: 900 },
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    },
    rootPids: () => pidsMatchingCmd(userDataDir),
    async open(url) {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(600);
      const sid = `p${pageFor.size}`;
      pageFor.set(sid, page);
      return sid;
    },
    async act(sid, a) {
      return playwrightAct(pageFor.get(sid), a);
    },
    async assertValue(sid, expression) {
      return pageFor.get(sid).evaluate(expression);
    },
    async close(sid) {
      const page = pageFor.get(sid);
      if (page) { await page.close().catch(() => {}); pageFor.delete(sid); }
    },
    async teardown() {
      await context?.close().catch(() => {});
    },
  };
}

// ------------------------------ lightpanda ------------------------------
// Same playwright-core action executor as chromium, but connected over CDP
// to Lightpanda's serve daemon (bench/vendor). See ../engines.mjs for the
// fetch-bench twin of this adapter.

function lightpandaEngine(port) {
  const BIN = join(REPO, "bench", "vendor", "lightpanda-aarch64-macos");
  let proc;
  let browser;
  const pageFor = new Map();
  const listening = () => pidsOnPort(port).length > 0;
  async function spawnDaemon() {
    proc = spawn(BIN, ["serve", "--host", "127.0.0.1", "--port", String(port)], {
      stdio: "ignore",
      env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    });
    for (let i = 0; i < 100; i++) {
      if (listening()) return;
      await sleep(200);
    }
    throw new Error("lightpanda daemon did not start listening");
  }
  async function connect() {
    const { chromium } = await import("playwright-core");
    if (!listening()) await spawnDaemon();
    browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}`, { timeout: 10000 });
  }
  async function restartAfterStuckTarget() {
    await browser?.close().catch(() => {});
    try { proc?.kill("SIGKILL"); } catch {}
    for (const pid of pidsOnPort(port)) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
    for (let attempt = 0; attempt < 50 && listening(); attempt += 1) {
      await sleep(20);
    }
    browser = undefined;
    proc = undefined;
    await connect();
  }
  async function createPage() {
    const context = browser.contexts()[0] || (await browser.newContext());
    try {
      return await context.newPage();
    } catch (error) {
      if (!String(error?.message || error).includes("TargetAlreadyLoaded")) throw error;
      // Lightpanda currently exposes one target. A timed-out navigation can
      // leave that target occupied even after Playwright closes the Page;
      // restart the lean daemon so one external-site failure does not
      // invalidate every later task in the corpus.
      await restartAfterStuckTarget();
      const recoveredContext = browser.contexts()[0] || (await browser.newContext());
      return recoveredContext.newPage();
    }
  }
  return {
    name: "lightpanda",
    async setup() {
      if (!existsSync(BIN)) throw new Error(`missing ${BIN} — download a Lightpanda release first`);
      await connect();
    },
    rootPids: () => pidsOnPort(port),
    async open(url) {
      if (!browser?.isConnected()) await connect();
      const page = await createPage();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(600);
      const sid = `p${pageFor.size}`;
      pageFor.set(sid, page);
      return sid;
    },
    async act(sid, a) {
      return playwrightAct(pageFor.get(sid), a);
    },
    async assertValue(sid, expression) {
      return pageFor.get(sid).evaluate(expression);
    },
    async close(sid) {
      const page = pageFor.get(sid);
      if (page) { await page.close().catch(() => {}); pageFor.delete(sid); }
    },
    async teardown() {
      await browser?.close().catch(() => {});
      try { if (proc) proc.kill("SIGKILL"); } catch {}
      for (const pid of pidsOnPort(port)) { try { process.kill(pid, "SIGKILL"); } catch {} }
    },
  };
}

// ------------------------------- scoring -------------------------------

function checkAssertion(assert, value) {
  if (assert.equals !== undefined) {
    return { pass: JSON.stringify(value) === JSON.stringify(assert.equals), value };
  }
  if (assert.contains !== undefined) {
    return { pass: String(value ?? "").includes(String(assert.contains)), value };
  }
  if (assert.gte !== undefined) return { pass: Number(value) >= assert.gte, value };
  if (assert.lte !== undefined) return { pass: Number(value) <= assert.lte, value };
  if (assert.truthy) return { pass: Boolean(value), value };
  throw new Error("assertion has no equals/contains/gte/lte/truthy");
}

async function runTaskOnEngine(engine, task) {
  const url = taskUrl(task);
  const t0 = performance.now();
  let sid;
  const errors = [];
  try {
    sid = await engine.open(url);
    for (const a of task.actions ?? []) {
      try {
        await engine.act(sid, a);
      } catch (e) {
        errors.push(`${a.do}: ${String(e?.message || e).slice(0, 140)}`);
      }
    }
    const value = await engine.assertValue(sid, task.assert.expression);
    const { pass } = checkAssertion(task.assert, value);
    const latencyMs = performance.now() - t0;
    return { ok: pass, value, latencyMs: round(latencyMs, 0), errors };
  } catch (e) {
    return { ok: false, value: null, latencyMs: round(performance.now() - t0, 0), errors: [...errors, String(e?.message || e).slice(0, 200)] };
  } finally {
    if (sid && !flag("keep-sessions")) await engine.close(sid).catch(() => {});
  }
}

async function main() {
  let tasks = ALL_TASKS;
  if (ONLY) tasks = tasks.filter((t) => ONLY.split(",").includes(t.category));
  if (TASK_FILTER) tasks = tasks.filter((t) => TASK_FILTER.split(",").includes(t.id));
  if (tasks.length === 0) { console.error("[ixn] no tasks matched filter"); process.exit(2); }

  if (!existsSync(STEER_BIN) && ENGINES.includes("steer")) {
    console.error(`[ixn] missing ${STEER_BIN} — build: (cd native && cargo build --release -p steer-cli)`);
    process.exit(2);
  }

  const pagesDir = join(HERE, "pages");
  const pageServer = await startPageServer(pagesDir, PAGE_PORT);
  console.error(`[ixn] serving ${pagesDir} on :${PAGE_PORT}; ${tasks.length} tasks x [${ENGINES.join(", ")}]`);

  const factories = {
    chromium: () => chromiumEngine(CHROME),
    steer: () => steerEngine(STEER_PORT),
    lightpanda: () => lightpandaEngine(LIGHTPANDA_PORT),
  };
  const engines = {};
  for (const name of ENGINES) {
    engines[name] = factories[name]();
    await engines[name].setup();
  }
  // Ground truth first so we can flag invalid tasks (chromium itself failing).
  const engineOrder = ["chromium", "steer", "lightpanda"].filter((n) => ENGINES.includes(n));

  const results = [];
  for (const task of tasks) {
    const row = { id: task.id, category: task.category, url: taskUrl(task), engines: {} };
    for (const name of engineOrder) {
      const stop = await startAsyncSampler(engines[name].rootPids(), 200);
      const r = await runTaskOnEngine(engines[name], task);
      const s = await stop();
      row.engines[name] = { ...r, peakRssMb: round(s.peakRssMb, 1), cpuSec: round(s.cpuSec, 3) };
    }
    const c = row.engines.chromium;
    row.valid = c ? c.ok : true; // task is valid iff chromium can do it
    const tag = `${row.valid ? "" : "[INVALID] "}`;
    const testEngines = engineOrder.filter((n) => n !== "chromium");
    console.error(
      `[ixn] ${tag}${task.category}/${task.id.padEnd(28)} ` +
      (c ? `chrome=${c.ok ? "ok " : "FAIL"} ` : "") +
      testEngines.map((n) => {
        const x = row.engines[n];
        return x ? `${n}=${x.ok ? "ok " : "FAIL"} lat=${x.latencyMs}ms rss=${x.peakRssMb}MB${x.errors.length ? " err:" + x.errors[0] : ""}` : "";
      }).join("  ")
    );
    results.push(row);
  }

  if (!flag("keep-open")) for (const name of engineOrder) await engines[name].teardown().catch(() => {});
  pageServer.close();

  // Aggregate: each test engine's success is measured over VALID tasks
  // (chromium-passable), per category and overall.
  const testEngines = engineOrder.filter((n) => n !== "chromium");
  const valid = results.filter((r) => r.valid);
  const byCat = {};
  for (const r of valid) {
    const c = (byCat[r.category] ??= {});
    for (const n of testEngines) {
      const e = (c[n] ??= { total: 0, ok: 0, lat: [], rss: [] });
      e.total++;
      if (r.engines[n]?.ok) e.ok++;
      if (r.engines[n]) { e.lat.push(r.engines[n].latencyMs); e.rss.push(r.engines[n].peakRssMb); }
    }
  }
  const catRows = Object.entries(byCat).map(([category, perEngine]) => {
    const row = { category, tasks: Object.values(perEngine)[0]?.total ?? 0 };
    for (const [n, e] of Object.entries(perEngine)) {
      row[n] = { passRate: round(e.ok / e.total, 3), medianLatMs: median(e.lat), medianRssMb: median(e.rss) };
    }
    return row;
  });
  const summary = {
    totalTasks: results.length,
    validTasks: valid.length,
    invalidTasks: results.length - valid.length,
    engines: Object.fromEntries(testEngines.map((n) => {
      const passed = valid.filter((r) => r.engines[n]?.ok).length;
      return [n, { passed, passRate: round(passed / Math.max(1, valid.length), 3) }];
    })),
    byCategory: catRows,
  };
  for (const n of testEngines) {
    console.error(
      `\n[ixn] SUMMARY ${n} passed ${summary.engines[n].passed}/${summary.validTasks} valid tasks ` +
      `(${(summary.engines[n].passRate * 100).toFixed(1)}%); ${summary.invalidTasks} invalid (chromium couldn't do them)`
    );
  }
  for (const c of catRows) {
    const cells = testEngines.map((n) => `${n}=${(c[n].passRate * 100).toFixed(0).padStart(3)}% lat=${c[n].medianLatMs}ms rss=${c[n].medianRssMb}MB`);
    console.error(`[ixn]   ${c.category.padEnd(20)} (${c.tasks} tasks)  ${cells.join("  ")}`);
  }

  await mkdir(join(HERE, "results"), { recursive: true });
  await writeFile(join(HERE, OUT), JSON.stringify({ when: new Date().toISOString(), summary, results }, null, 2));
  console.error(`[ixn] wrote ${OUT}`);
}

main().catch((e) => { console.error("[ixn] FATAL", e); process.exit(1); });
