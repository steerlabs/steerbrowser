/**
 * humanwalk — drive 50 real sites through a RICH, multi-step human session and
 * verify state after every action. Goes beyond agentwalk's single pass: per
 * site it reads (multi-scroll), hovers a menu, navigates a link, goes back,
 * searches + submits, types incrementally, and clicks a second target — each
 * with a concrete check. Engine defects (must be zero) are separated from
 * benign site behavior (anti-bot blocks, modal/JS-controlled search, SPAs).
 *
 *   STEER_URL=http://127.0.0.1:8788 CONC=3 npx tsx tools/scenarios/humanwalk.ts [n]
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const SITES = [
  // News (8)
  "https://www.bbc.com/news", "https://www.theguardian.com/international", "https://www.npr.org/",
  "https://apnews.com/", "https://arstechnica.com/", "https://www.theverge.com/",
  "https://techcrunch.com/", "https://www.reuters.com/",
  // Reference (6)
  "https://en.wikipedia.org/wiki/Computer", "https://en.wikipedia.org/wiki/Cat",
  "https://developer.mozilla.org/en-US/docs/Web/CSS", "https://www.britannica.com/",
  "https://www.merriam-webster.com/", "https://en.wiktionary.org/wiki/example",
  // Dev / docs (8)
  "https://react.dev/", "https://vuejs.org/", "https://www.rust-lang.org/", "https://www.python.org/",
  "https://go.dev/", "https://stackoverflow.com/questions", "https://github.com/rust-lang/rust",
  "https://tailwindcss.com/docs/installation",
  // Ecommerce (4)
  "https://www.ebay.com/", "https://www.etsy.com/", "https://www.target.com/", "https://www.ikea.com/",
  // Social / forum (5)
  "https://old.reddit.com/r/programming/", "https://news.ycombinator.com/news", "https://lobste.rs/",
  "https://dev.to/", "https://medium.com/",
  // SaaS / marketing (6)
  "https://stripe.com/", "https://vercel.com/", "https://www.netlify.com/", "https://blog.cloudflare.com/",
  "https://www.notion.so/", "https://www.figma.com/",
  // Gov / edu (5)
  "https://www.gov.uk/", "https://www.nasa.gov/", "https://www.who.int/", "https://www.mit.edu/",
  "https://archive.org/",
  // Search (3)
  "https://www.bing.com/", "https://duckduckgo.com/html/", "https://www.ecosia.org/",
  // Media (3)
  "https://www.espn.com/", "https://www.rottentomatoes.com/", "https://www.goodreads.com/",
  // Forms / misc (2)
  "https://httpbin.org/forms/post", "https://weather.com/",
];

type Issue = { tag: string; detail: string };
interface SiteReport {
  url: string;
  blocked: boolean;
  engine: Issue[];
  steps: string[];
  notes: string[];
  wallMs?: number;
}

const BLOCK_MARKERS = [
  "verify you are human", "are you a robot", "unusual traffic", "access denied", "captcha",
  "cf-browser-verification", "just a moment", "checking your browser", "enable javascript and cookies",
  "request blocked", "pardon our interruption", "to continue, please", "ddos protection by", "px-captcha",
];

const ev = async (rt: NativeRuntime, expr: string, ms = 15000): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function sameSite(a: string, b: string): boolean {
  try {
    return new URL(a).host.replace(/^www\./, "") === new URL(b).host.replace(/^www\./, "");
  } catch { return false; }
}
function absUrl(href: string, base: string): string | null {
  try { return new URL(href, base).href; } catch { return null; }
}

const FIND_INPUT = `
  const stableId = (id) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id);
  const sel = (el) => {
    if (el.id && stableId(el.id)) return '#' + el.id;
    if (el.name) return el.tagName.toLowerCase() + '[name="' + el.name + '"]';
    const al = el.getAttribute && el.getAttribute('aria-label');
    if (al) return el.tagName.toLowerCase() + '[aria-label="' + al.replace(/"/g,'\\\\"') + '"]';
    return null;
  };
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 8; };
  const editable = (el) => el.isContentEditable || ['textbox','searchbox','combobox'].includes((el.getAttribute('role')||'').toLowerCase());
  const inputs = [...document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"]')];
  const score = (el) => {
    const t = (el.type || 'text').toLowerCase();
    if (el.tagName === 'INPUT' && ['hidden','checkbox','radio','submit','button','file','range','color'].includes(t)) return -1;
    if (el.tagName === 'INPUT' && t === 'search') return 5;
    const hint = ((el.name||'') + ' ' + (el.placeholder||'') + ' ' + (el.getAttribute('aria-label')||'')).toLowerCase();
    if (/search|query|\\bq\\b|find|ask/.test(hint)) return 4;
    if (editable(el)) return 3;
    if (el.tagName === 'TEXTAREA') return 2;
    if (el.tagName === 'INPUT' && ['text','email',''].includes(t)) return 1;
    return -1;
  };
  let best = null, bestScore = 0;
  for (const el of inputs) { if (!vis(el)) continue; const s = score(el); if (s > bestScore && sel(el)) { best = el; bestScore = s; } }
  if (best) return { kind: 'input', selector: sel(best), valueHost: (best.tagName === 'INPUT' || best.tagName === 'TEXTAREA') };
  const trig = [...document.querySelectorAll('button, a, [role="button"]')].filter(vis).find((el) => {
    const h = ((el.getAttribute('aria-label')||'') + ' ' + (el.className||'') + ' ' + (el.id||'') + ' ' + (el.textContent||'')).toLowerCase();
    return /search/.test(h);
  });
  if (trig) return { kind: 'trigger', selector: sel(trig) || null };
  return null;
`;

async function runSite(baseUrl: string, url: string): Promise<SiteReport> {
  const rep: SiteReport = { url, blocked: false, engine: [], steps: [], notes: [] };
  const rt = new NativeRuntime(baseUrl, {});
  const engine = (tag: string, detail: string) => rep.engine.push({ tag, detail });
  try {
    // 1) LOAD
    let res;
    try {
      res = await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
    } catch (e) {
      engine("load-throw", e instanceof Error ? e.message.slice(0, 80) : String(e));
      return rep;
    }
    const links = res.links ?? [];
    let curUrl = ((await ev(rt, "return location.href")) as string) || res.url || url;
    const bodyText = (await ev(rt, "return (document.body?document.body.innerText:'').replace(/\\s+/g,' ').trim().slice(0,4000)")) as string;
    const lower = (typeof bodyText === "string" ? bodyText : "").toLowerCase();
    const title = res.title ?? "";
    rep.blocked = BLOCK_MARKERS.some((m) => lower.includes(m)) || (/\b(403|forbidden)\b/.test(lower) && lower.length < 600);
    rep.steps.push(`load "${title.slice(0, 20)}" links=${links.length} text=${typeof bodyText === "string" ? bodyText.length : "?"}`);
    if (rep.blocked) { rep.notes.push("anti-bot/block page"); }
    else {
      const hasContent = title.length > 0 || (typeof bodyText === "string" && bodyText.length > 200) || links.length > 3;
      if (!hasContent) engine("blank-render", `title=${title.length} text=${typeof bodyText === "string" ? bodyText.length : "?"}`);
    }

    // 2) READ-SCROLL (3 steps down, then back to top)
    const geo = (await ev(rt, "const d=document.documentElement; return JSON.stringify({sh:d.scrollHeight, ih:window.innerHeight})")) as string;
    const { sh, ih } = JSON.parse(typeof geo === "string" ? geo : '{"sh":0,"ih":0}');
    if (!rep.blocked && sh > ih + 80) {
      let lastY = 0, advanced = 0; let maxAct = 0;
      for (let i = 0; i < 3; i++) {
        const t = Date.now();
        await rt.actBatch([{ type: "scroll", y: 700, amount: 700, coordinateOrigin: "viewport" }], { skipExtraction: true });
        maxAct = Math.max(maxAct, Date.now() - t);
        const y = (await ev(rt, "return Math.round(window.scrollY||document.scrollingElement.scrollTop||0)")) as number;
        if (typeof y === "number" && y > lastY) { advanced++; lastY = y; }
      }
      rep.steps.push(`read-scroll y->${lastY} (${advanced}/3 advanced, maxAct=${maxAct}ms)`);
      if (advanced === 0) engine("scroll-dead", `scrollH=${sh} never advanced`);
      if (maxAct > 2500) engine("slow-act", `scroll+observe=${maxAct}ms`);
      await rt.actBatch([{ type: "scroll", y: 0, amount: -5000, coordinateOrigin: "viewport" }], { skipExtraction: true });
    }

    // 3) HOVER a top nav element (must not crash runtime)
    if (!rep.blocked) {
      const hoverSel = (await ev(rt, `
        const a = [...document.querySelectorAll('header a, nav a, a')].find(a => { const r=a.getBoundingClientRect(); return r.width>10 && r.height>6 && r.top<400 && (a.textContent||'').trim(); });
        if (!a) return null; a.setAttribute('data-hw-h','1'); return 'a[data-hw-h="1"]';
      `)) as string | null;
      if (hoverSel) {
        await rt.actBatch([{ type: "hover", selector: hoverSel }], { skipExtraction: true }).catch(() => {});
        const live = await ev(rt, "return 3*3");
        if (live !== 9) engine("hover-killed-runtime", "after hover nav");
        else rep.steps.push("hover ok");
      }
    }

    // 4) NAVIGATE a real same-site link -> verify content
    let navigatedFrom: string | null = null;
    if (!rep.blocked) {
      const cand = links.find((l) => {
        const abs = absUrl(l.href || "", curUrl);
        return abs && abs.startsWith("http") && sameSite(abs, curUrl) && abs.split("#")[0] !== curUrl.split("#")[0] && (l.text || "").trim().length > 1 && !!l.selector;
      });
      if (cand) {
        navigatedFrom = curUrl;
        await rt.actBatch([{ type: "click", selector: cand.selector! }], { skipExtraction: true }).catch(() => {});
        await sleep(900);
        const live = await ev(rt, "return 2+2");
        if (live !== 4) { engine("click-killed-runtime", `after click "${(cand.text || "").trim().slice(0, 20)}"`); }
        else {
          const after = (await ev(rt, "return location.href")) as string;
          const t2 = (await ev(rt, "return (document.body?document.body.innerText:'').trim().length")) as number;
          if (typeof after === "string" && after.split("#")[0] !== curUrl.split("#")[0]) {
            rep.steps.push(`nav -> ${String(after).slice(0, 42)} text=${t2}`);
            if (typeof t2 === "number" && t2 < 30 && !rep.blocked) rep.notes.push(`thin-after-nav text=${t2}`);
            curUrl = String(after);
          } else { rep.notes.push(`click no-nav "${(cand.text || "").trim().slice(0, 18)}"`); navigatedFrom = null; }
        }
      } else rep.notes.push(`no same-site link (of ${links.length})`);
    }

    // 5) BACK navigation -> verify we return
    if (navigatedFrom) {
      await ev(rt, "history.back(); return true");
      await sleep(900);
      const backUrl = (await ev(rt, "return location.href")) as string;
      const live = await ev(rt, "return 5+5");
      if (live !== 10) engine("back-killed-runtime", "after history.back()");
      else if (typeof backUrl === "string" && backUrl.split("#")[0] === navigatedFrom.split("#")[0]) {
        rep.steps.push("back ok");
        curUrl = backUrl;
      } else rep.notes.push(`back landed ${String(backUrl).slice(0, 36)} (expected ${navigatedFrom.slice(0, 30)})`);
    }

    // 6) SEARCH: find input (or trigger modal), type incrementally, submit
    if (!rep.blocked) {
      let found = (await ev(rt, FIND_INPUT)) as { kind: string; selector: string | null; valueHost?: boolean } | null;
      if (found && found.kind === "trigger" && found.selector) {
        await rt.actBatch([{ type: "click", selector: found.selector }], { skipExtraction: true }).catch(() => {});
        await sleep(500);
        found = (await ev(rt, FIND_INPUT)) as typeof found;
      }
      if (found && found.kind === "input" && found.selector) {
        // incremental typing (human-like) then verify it holds
        await rt.actBatch([{ type: "type", selector: found.selector, value: "open source" }], { skipExtraction: true }).catch(() => {});
        const readProp = found.valueHost ? "el.value" : "el.textContent";
        const back = (await ev(rt, `const el=document.querySelector(${JSON.stringify(found.selector)}); return el? ${readProp}: null;`)) as string | null;
        if (back === "open source") {
          rep.steps.push(`type "${found.selector}" ok`);
          // submit via Enter and see if anything changes
          const beforeSearch = (await ev(rt, "return location.href")) as string;
          await rt.actBatch([{ type: "press", selector: found.selector, key: "Enter" }], { skipExtraction: true }).catch(() => {});
          await sleep(1000);
          const afterSearch = (await ev(rt, "return location.href")) as string;
          if (typeof afterSearch === "string" && afterSearch !== beforeSearch) rep.steps.push(`search submit -> ${String(afterSearch).slice(0, 38)}`);
          else rep.notes.push("search submit no-url-change");
        } else if (found.valueHost) {
          // Standard <input>/<textarea> that won't hold typed text. Re-check
          // whether it's still focusable & a real control (JS-controlled search
          // boxes that open a modal are benign); flag only if it looks inert.
          const info = (await ev(rt, `const el=document.querySelector(${JSON.stringify(found.selector)}); return el?JSON.stringify({ro:el.readOnly,dis:el.disabled,active:document.activeElement===el}):null;`)) as string;
          const o = typeof info === "string" ? JSON.parse(info) : {};
          if (o && !o.ro && !o.dis && o.active) engine("fill-no-hold", `${found.selector} read="${String(back).slice(0, 16)}" (focused, not held)`);
          else rep.notes.push(`type didn't hold (ro=${o?.ro} dis=${o?.dis} active=${o?.active}) — likely JS-controlled`);
        } else rep.notes.push(`contenteditable read="${String(back).slice(0, 16)}"`);
      } else rep.notes.push("no text input");
    }

    // 7) SECOND interaction: click a button/interactable, verify liveness
    if (!rep.blocked) {
      const btn = (await ev(rt, `
        const b = [...document.querySelectorAll('button, [role="button"]')].find(b => { const r=b.getBoundingClientRect(); return r.width>16 && r.height>10; });
        if (!b) return null; b.setAttribute('data-hw-b','1'); return 'button[data-hw-b="1"],[data-hw-b="1"]';
      `)) as string | null;
      if (btn) {
        await rt.actBatch([{ type: "click", selector: btn }], { skipExtraction: true }).catch(() => {});
        const live = await ev(rt, "return 6*7");
        if (live !== 42) engine("button-killed-runtime", "after clicking a button");
        else rep.steps.push("button-click ok");
      }
    }

    // 8) FINAL liveness
    const alive = await ev(rt, "return 7*7");
    if (alive !== 49) engine("runtime-dead", `final liveness=${JSON.stringify(alive)}`);
    return rep;
  } catch (e) {
    engine("harness-fatal", e instanceof Error ? e.message.slice(0, 80) : String(e));
    return rep;
  } finally {
    await rt.close().catch(() => {});
  }
}

function printReport(r: SiteReport): void {
  const flag = r.engine.length ? "ENGINE" : r.blocked ? "block " : "ok    ";
  const eng = r.engine.map((e) => `[!${e.tag}:${e.detail}]`).join(" ");
  const notes = r.notes.length ? `  {${r.notes.join("; ")}}` : "";
  console.log(`${flag} ${r.url}  (${r.wallMs ?? "?"}ms)`);
  console.log(`       ${r.steps.join(" | ")}${notes}${eng ? "\n       " + eng : ""}`);
}

const SITE_HARD_CAP_MS = 120_000;
async function pool(items: string[], n: number, fn: (t: string) => Promise<SiteReport>): Promise<SiteReport[]> {
  const out: SiteReport[] = [];
  let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const idx = i++;
      const url = items[idx];
      const t0 = Date.now();
      const timeout = new Promise<SiteReport>((resolve) =>
        setTimeout(() => resolve({ url, blocked: false, engine: [{ tag: "site-hang", detail: `exceeded ${SITE_HARD_CAP_MS}ms` }], steps: ["HARD-CAP"], notes: [] }), SITE_HARD_CAP_MS));
      const rep = await Promise.race([fn(url), timeout]);
      rep.wallMs = Date.now() - t0;
      out[idx] = rep;
      printReport(rep);
    }
  });
  await Promise.all(workers);
  return out;
}

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const n = process.argv[2] ? Number(process.argv[2]) : SITES.length;
  const urls = SITES.slice(0, n);
  const conc = Number(process.env.CONC ?? 3);
  const reports = await pool(urls, conc, (u) => runSite(baseUrl, u));

  let engineSites = 0, blocked = 0, clean = 0;
  const engineList: string[] = [];
  for (const r of reports) {
    if (r.engine.length) { engineSites++; engineList.push(`${r.url}  ${r.engine.map((e) => `[!${e.tag}:${e.detail}]`).join(" ")}`); }
    else if (r.blocked) blocked++; else clean++;
  }
  console.log(`\nHUMANWALK SUMMARY: ${reports.length} sites | clean=${clean} blocked=${blocked} ENGINE-DEFECTS=${engineSites}`);
  if (engineList.length) { console.log("ENGINE DEFECT SITES:"); for (const u of engineList) console.log("  " + u); }
}

main().catch((e) => { console.error(e); process.exit(2); });
