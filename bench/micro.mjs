// Perf micro-benchmark for the architectural optimization push.
//
// Starts THIS worktree's release daemon with phase tracing on, fetches a
// fixed "slow set" of heavy pages, and attributes cost per phase so an
// optimizer sees exactly what moved: client latency, engine `observe`
// (extraction/markdown) time, `script-execution` (JS settle), `total-load`,
// DOM node count, and daemon RSS.
//
// Usage: node bench/micro.mjs [--port 8899] [--out results/micro.json]
// Run before AND after a change; compare JSON. Lower total + observe + rss =
// win, but `contentLen`/`factHit` must NOT collapse — speed that drops the
// actual content is not a win.

import { spawn, execSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const REPO = new URL("..", import.meta.url).pathname;
const BIN = `${REPO}native/target/release/steer`;
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const PORT = Number(arg("port", "8899"));
const OUT = arg("out", "results/micro.json");
const LOG = `/tmp/steer-micro-${PORT}.log`;
const base = `http://127.0.0.1:${PORT}`;

const SLOW_SET = [
  { id: "spec", url: "https://html.spec.whatwg.org/", fact: "HTML Standard" },
  { id: "mdn-methods", url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods", fact: "GET" },
  { id: "apnews", url: "https://apnews.com/", fact: null },
  { id: "nytimes", url: "https://www.nytimes.com/", fact: null },
  { id: "guardian", url: "https://www.theguardian.com/international", fact: null },
  { id: "github", url: "https://github.com/vercel/next.js", fact: "next.js" },
  { id: "react", url: "https://react.dev/", fact: "React" },
  { id: "wikipedia", url: "https://en.wikipedia.org/wiki/Large_language_model", fact: "large language model" },
  { id: "example", url: "https://example.com", fact: "Example Domain" },
];

const sh = (c) => execSync(c, { encoding: "utf8" });
function daemonPid() {
  try { return Number(sh(`lsof -nP -iTCP:${PORT} -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | head -1`).trim()) || null; }
  catch { return null; }
}
function rssMb(p) { try { return Math.round(Number(sh(`ps -o rss= -p ${p}`).trim()) / 1024); } catch { return 0; } }
async function health() { try { return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } }

function traceNums(log, url) {
  const last = (re) => { const m = [...log.matchAll(re)]; return m.length ? Number(m[m.length - 1][1]) : null; };
  const esc = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    observeMs: last(/observe cached-ms=(\d+)/g),
    scriptMs: last(new RegExp(`${esc} script-execution-ms=(\\d+)`, "g")) ?? last(/script-execution-ms=(\d+)/g),
    totalLoadMs: last(new RegExp(`${esc} total-load-ms=(\\d+)`, "g")) ?? last(/total-load-ms=(\d+)/g),
    settleMs: last(/phase settle_agent_app duration-ms=(\d+)/g),
    domNodes: last(/dom-nodes=(\d+)/g),
  };
}

async function main() {
  try { sh(`lsof -nP -iTCP:${PORT} -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | xargs -r kill -9 2>/dev/null || true`); } catch {}
  if (!existsSync(BIN)) { console.error(`[micro] missing ${BIN} — build first: (cd native && cargo build --release -p steer-cli)`); process.exit(2); }
  const proc = spawn("bash", ["-c", `exec '${BIN}' serve --host 127.0.0.1 --port ${PORT} > '${LOG}' 2>&1`], {
    stdio: "ignore", env: { ...process.env, STEER_NATIVE_TRACE_NAV: "1" },
  });
  for (let i = 0; i < 120 && !(await health()); i++) await sleep(200);
  if (!(await health())) { console.error("[micro] daemon never healthy; see", LOG); process.exit(2); }
  const dp = daemonPid();
  console.error(`[micro] daemon pid=${dp} idle-rss=${rssMb(dp)}MB`);

  const rows = [];
  let peakRss = 0;
  for (const t of SLOW_SET) {
    writeFileSync(LOG, "");
    const s = performance.now();
    let content = "";
    try {
      const r = await fetch(`${base}/browse`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: t.url, output: "markdown", timeout: 60000 }), signal: AbortSignal.timeout(90000) });
      content = (await r.json()).content || "";
    } catch {}
    const latMs = Math.round(performance.now() - s);
    await sleep(200);
    let log = ""; try { log = readFileSync(LOG, "utf8"); } catch {}
    const tr = traceNums(log, t.url);
    const rss = rssMb(dp); peakRss = Math.max(peakRss, rss);
    const factHit = t.fact ? content.toLowerCase().includes(t.fact.toLowerCase()) : null;
    rows.push({ id: t.id, latMs, ...tr, rssMb: rss, contentLen: content.length, factHit });
    console.error(`[micro] ${t.id.padEnd(12)} lat=${String(latMs).padStart(6)}ms observe=${String(tr.observeMs ?? "-").padStart(6)} script=${String(tr.scriptMs ?? "-").padStart(6)} load=${String(tr.totalLoadMs ?? "-").padStart(5)} nodes=${tr.domNodes ?? "-"} rss=${rss}MB len=${content.length} fact=${factHit}`);
  }
  try { proc.kill("SIGKILL"); } catch {}
  try { sh(`lsof -nP -iTCP:${PORT} -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | xargs -r kill -9 2>/dev/null || true`); } catch {}

  const lat = rows.map((r) => r.latMs).sort((a, b) => a - b);
  const summary = {
    medianLatMs: lat[Math.floor(lat.length / 2)],
    totalLatMs: lat.reduce((a, b) => a + b, 0),
    peakRssMb: peakRss,
    factHits: rows.filter((r) => r.factHit === true).length,
    factTotal: rows.filter((r) => r.factHit !== null).length,
  };
  console.error(`[micro] SUMMARY median=${summary.medianLatMs}ms total=${summary.totalLatMs}ms peakRss=${summary.peakRssMb}MB facts=${summary.factHits}/${summary.factTotal}`);
  mkdirSync(new URL("results/", import.meta.url), { recursive: true });
  writeFileSync(new URL(OUT, import.meta.url), JSON.stringify({ when: new Date().toISOString(), summary, rows }, null, 2));
  console.error(`[micro] wrote ${OUT}`);
}
main().catch((e) => { console.error("[micro] FATAL", e); process.exit(1); });
