/**
 * agentwalk — drive the browser like a human across many real sites and surface
 * ENGINE defects (things the browser must get right) separately from benign
 * site behavior (anti-bot blocks, non-navigating buttons, modal-only search).
 *
 * Per site it runs a realistic session:
 *   load -> render/perf sanity -> scroll -> navigate a real link -> search
 *   (with search-trigger-modal fallback) -> back -> final liveness.
 *
 * Engine defects (must be zero): load throw/timeout, blank render on a real
 * page, dead scroll, getComputedStyle perf regression, fill not holding on a
 * standard <input>, click crashing the runtime, runtime death.
 *
 * Usage:
 *   STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/agentwalk.ts [n] [urlsFile]
 *   STEER_URL=... npx tsx tools/scenarios/agentwalk.ts -- https://one.site
 */
import { readFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const SITES = [
  // News
  "https://www.bbc.com/news", "https://www.cnn.com/", "https://www.nytimes.com/",
  "https://www.theguardian.com/international", "https://apnews.com/", "https://www.npr.org/",
  "https://www.reuters.com/", "https://www.aljazeera.com/", "https://arstechnica.com/",
  "https://techcrunch.com/", "https://www.theverge.com/", "https://www.wired.com/",
  "https://www.washingtonpost.com/", "https://www.economist.com/", "https://www.ft.com/",
  // Reference / wiki / dictionary
  "https://en.wikipedia.org/wiki/Computer", "https://en.wikipedia.org/wiki/Cat",
  "https://www.wikipedia.org/", "https://en.wiktionary.org/wiki/example",
  "https://www.wikihow.com/Main-Page", "https://www.britannica.com/",
  "https://www.merriam-webster.com/", "https://dictionary.cambridge.org/",
  "https://www.thesaurus.com/", "https://www.dictionary.com/",
  // Dev / docs / code
  "https://developer.mozilla.org/en-US/docs/Web/CSS", "https://react.dev/",
  "https://vuejs.org/", "https://svelte.dev/", "https://www.rust-lang.org/",
  "https://www.python.org/", "https://docs.python.org/3/", "https://nodejs.org/en",
  "https://go.dev/", "https://kubernetes.io/", "https://www.docker.com/",
  "https://stackoverflow.com/questions", "https://github.com/rust-lang/rust",
  "https://about.gitlab.com/", "https://www.npmjs.com/", "https://pypi.org/project/requests/",
  "https://crates.io/", "https://tailwindcss.com/docs/installation",
  "https://flask.palletsprojects.com/en/stable/quickstart/",
  "https://docs.djangoproject.com/en/stable/intro/tutorial01/",
  "https://developer.apple.com/documentation/swift", "https://learn.microsoft.com/en-us/",
  "https://www.w3.org/", "https://html.spec.whatwg.org/", "https://web.dev/",
  // Ecommerce
  "https://www.amazon.com/", "https://www.ebay.com/", "https://www.etsy.com/",
  "https://www.walmart.com/", "https://www.target.com/", "https://www.bestbuy.com/",
  "https://www.ikea.com/", "https://www.homedepot.com/", "https://www.newegg.com/",
  "https://www.wayfair.com/", "https://shop.app/", "https://www.shopify.com/",
  // Social / forums / content
  "https://old.reddit.com/", "https://www.reddit.com/", "https://news.ycombinator.com/news",
  "https://lobste.rs/", "https://www.quora.com/", "https://medium.com/",
  "https://dev.to/", "https://mastodon.social/explore", "https://substack.com/",
  // SaaS / marketing
  "https://stripe.com/", "https://vercel.com/", "https://www.netlify.com/",
  "https://blog.cloudflare.com/", "https://www.notion.so/", "https://www.figma.com/",
  "https://linear.app/", "https://slack.com/", "https://zoom.us/",
  "https://www.atlassian.com/", "https://www.hubspot.com/", "https://openai.com/",
  // Gov / edu / org
  "https://www.gov.uk/", "https://www.nasa.gov/", "https://www.who.int/",
  "https://european-union.europa.eu/index_en", "https://www.nih.gov/", "https://www.usa.gov/",
  "https://www.mit.edu/", "https://www.stanford.edu/", "https://www.harvard.edu/",
  "https://archive.org/", "https://www.un.org/en/", "https://www.imf.org/en/Home",
  // Search engines
  "https://www.bing.com/", "https://duckduckgo.com/html/", "https://search.brave.com/",
  "https://www.ecosia.org/", "https://lite.duckduckgo.com/lite/",
  // Media / entertainment
  "https://www.imdb.com/", "https://www.espn.com/", "https://www.youtube.com/",
  "https://vimeo.com/", "https://www.twitch.tv/", "https://www.rottentomatoes.com/",
  "https://www.goodreads.com/", "https://www.last.fm/", "https://soundcloud.com/",
  "https://www.spotify.com/",
  // Travel / finance / jobs / misc
  "https://www.booking.com/", "https://www.tripadvisor.com/", "https://weather.com/",
  "https://finance.yahoo.com/", "https://www.indeed.com/", "https://www.craigslist.org/",
  "https://www.yelp.com/", "https://www.airbnb.com/", "https://www.coinbase.com/",
  "https://httpbin.org/forms/post",
];

type Issue = { kind: "engine" | "site"; tag: string; detail: string };

interface SiteReport {
  url: string;
  finalUrl: string;
  blocked: boolean;
  engine: Issue[];
  notes: string[];
  steps: string[];
  wallMs?: number;
}

const BLOCK_MARKERS = [
  "verify you are human", "are you a robot", "unusual traffic", "access denied",
  "captcha", "cf-browser-verification", "just a moment", "checking your browser",
  "enable javascript and cookies", "request blocked", "pardon our interruption",
  "to continue, please", "ddos protection by", "px-captcha",
];

const ev = async (rt: NativeRuntime, expr: string, ms = 15000): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};
const isErr = (v: unknown): v is { __err: string } =>
  typeof v === "object" && v !== null && "__err" in v;

function sameSite(a: string, b: string): boolean {
  try {
    const ha = new URL(a).host.replace(/^www\./, "");
    const hb = new URL(b).host.replace(/^www\./, "");
    return ha === hb;
  } catch {
    return false;
  }
}
function absUrl(href: string, base: string): string | null {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

// Find the best inline text input, OR a search-trigger button to open a modal.
const FIND_INPUT = `
  const stableId = (id) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id);
  const cssEscape = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : s;
  const sel = (el) => {
    if (el.id && stableId(el.id)) return '#' + el.id;
    if (el.name) return el.tagName.toLowerCase() + '[name="' + el.name + '"]';
    const al = el.getAttribute && el.getAttribute('aria-label');
    if (al) return el.tagName.toLowerCase() + '[aria-label="' + al.replace(/"/g,'\\\\"') + '"]';
    if (el.id) return '#' + cssEscape(el.id);
    return null;
  };
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 8; };
  const editable = (el) => el.isContentEditable || ['textbox','searchbox','combobox'].includes((el.getAttribute('role')||'').toLowerCase());
  const inputs = [...document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"]')];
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
  // No inline input: look for a search trigger to open a modal/expand.
  const trig = [...document.querySelectorAll('button, a, [role="button"]')].filter(vis).find((el) => {
    const h = ((el.getAttribute('aria-label')||'') + ' ' + (el.className||'') + ' ' + (el.id||'') + ' ' + (el.textContent||'')).toLowerCase();
    return /search/.test(h);
  });
  if (trig) return { kind: 'trigger', selector: sel(trig) || null };
  return null;
`;

async function runSite(baseUrl: string, url: string): Promise<SiteReport> {
  const rep: SiteReport = { url, finalUrl: url, blocked: false, engine: [], notes: [], steps: [] };
  const rt = new NativeRuntime(baseUrl, {});
  const engine = (tag: string, detail: string) => rep.engine.push({ kind: "engine", tag, detail });
  try {
    // --- load ---
    let res;
    try {
      res = await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
    } catch (e) {
      engine("load-throw", e instanceof Error ? e.message.slice(0, 80) : String(e));
      return rep;
    }
    const links = res.links ?? [];
    const interactables = res.interactables ?? [];
    rep.finalUrl = ((await ev(rt, "return location.href")) as string) || res.url || url;

    const bodyText = (await ev(rt, "return (document.body? document.body.innerText: '').replace(/\\s+/g,' ').trim().slice(0,4000)")) as string;
    const lowerBody = (typeof bodyText === "string" ? bodyText : "").toLowerCase();
    const title = res.title ?? "";
    rep.blocked = BLOCK_MARKERS.some((m) => lowerBody.includes(m)) ||
      (/\b(403|forbidden)\b/.test(lowerBody) && lowerBody.length < 600);
    rep.steps.push(`load title="${title.slice(0, 22)}" links=${links.length} inter=${interactables.length} text=${typeof bodyText === "string" ? bodyText.length : "?"}`);

    if (rep.blocked) {
      rep.notes.push("anti-bot/block page");
    } else {
      const hasContent = title.length > 0 || interactables.length > 3 ||
        (typeof bodyText === "string" && bodyText.length > 200) || links.length > 3;
      if (!hasContent) engine("blank-render", `title=${title.length} inter=${interactables.length} text=${typeof bodyText === "string" ? bodyText.length : "?"}`);
    }

    // --- render / perf sanity ---
    const perf = (await ev(rt, `
      const t0 = performance.now();
      const cs = getComputedStyle(document.body || document.documentElement);
      const color = cs.color; void color;
      const gcs = performance.now() - t0;
      const de = document.documentElement;
      return { gcs: Math.round(gcs), scrollH: Math.round(de.scrollHeight), vw: window.innerWidth, docW: Math.round(de.scrollWidth), ih: window.innerHeight };
    `)) as { gcs: number; scrollH: number; vw: number; docW: number; ih: number } | { __err: string };
    if (isErr(perf)) {
      engine("eval-dead", `perf eval failed: ${perf.__err.slice(0, 60)}`);
    } else {
      const over = perf.docW - perf.vw;
      // gcs here is a one-time COLD full-cascade cost; large pages legitimately
      // take ~0.7-0.9s. The agent-representative cost is the act/observe cycle
      // (measured below), which reuses warm style + text caches. Only flag gcs
      // when it's pathological (a quadratic/runaway layout), not merely large.
      rep.steps.push(`render gcs=${perf.gcs}ms scrollH=${perf.scrollH} over=${over}`);
      if (perf.gcs > 2500) engine("slow-gcs", `getComputedStyle(body)=${perf.gcs}ms (pathological)`);
      if (!rep.blocked && perf.scrollH < 200) engine("no-layout", `scrollH=${perf.scrollH}`);
      if (over > 200) rep.notes.push(`hoverflow over=${over}px`);

      // --- scroll (also the representative act-cycle latency probe) ---
      if (perf.scrollH > perf.ih + 80) {
        const beforeY = (await ev(rt, "return Math.round(window.scrollY||document.scrollingElement.scrollTop||0)")) as number;
        const tAct = Date.now();
        await rt.actBatch([{ type: "scroll", y: 800, amount: 800, coordinateOrigin: "viewport" }], {});
        const actMs = Date.now() - tAct;
        const afterY = (await ev(rt, "return Math.round(window.scrollY||document.scrollingElement.scrollTop||0)")) as number;
        if (typeof afterY === "number" && typeof beforeY === "number" && afterY > beforeY) {
          rep.steps.push(`scroll ${beforeY}->${afterY} act=${actMs}ms`);
        } else {
          engine("scroll-dead", `y ${beforeY}->${afterY} scrollH=${perf.scrollH}`);
        }
        // An act/observe cycle that reuses warm caches must stay snappy. A
        // multi-second re-observe on any page is an engine defect.
        if (actMs > 2500) engine("slow-act", `scroll+observe=${actMs}ms`);
        await rt.actBatch([{ type: "scroll", y: 0, amount: -2000, coordinateOrigin: "viewport" }], { skipExtraction: true });
      }
    }

    // --- navigate a real same-site link ---
    if (!rep.blocked) {
      const cand = links.find((l) => {
        const abs = absUrl(l.href || "", rep.finalUrl);
        if (!abs || !abs.startsWith("http")) return false;
        return sameSite(abs, rep.finalUrl) && abs.split("#")[0] !== rep.finalUrl.split("#")[0] &&
          (l.text || "").trim().length > 1 && !!l.selector;
      });
      if (cand) {
        const before = rep.finalUrl;
        const r = await rt.actBatch([{ type: "click", selector: cand.selector }], { skipExtraction: true }).catch((e) => ({ __err: String(e) }));
        const live = await ev(rt, "return 2+2");
        if (live !== 4) {
          engine("click-killed-runtime", `after click "${(cand.text || "").trim().slice(0, 20)}"`);
        } else {
          const after = (await ev(rt, "return location.href")) as string;
          const nav = typeof after === "string" && after.split("#")[0] !== before.split("#")[0];
          if (nav) {
            const t2 = (await ev(rt, "return (document.body?document.body.innerText:'').trim().length")) as number;
            rep.steps.push(`nav -> ${String(after).slice(0, 50)} text=${t2}`);
            if (!rep.blocked && typeof t2 === "number" && t2 < 30) {
              const blockedAfter = false; // best effort; small pages exist
              if (!blockedAfter) rep.notes.push(`thin-after-nav text=${t2}`);
            }
            rep.finalUrl = String(after);
          } else {
            rep.notes.push(`click no-nav "${(cand.text || "").trim().slice(0, 20)}"`);
          }
          if (isErr(r)) rep.notes.push("click action error");
        }
      } else {
        rep.notes.push(`no same-site link (of ${links.length})`);
      }
    }

    // --- search / type (with modal-trigger fallback) ---
    if (!rep.blocked) {
      let found = (await ev(rt, FIND_INPUT)) as { kind: string; selector: string | null; valueHost?: boolean } | null;
      if (found && found.kind === "trigger" && found.selector) {
        await rt.actBatch([{ type: "click", selector: found.selector }], { skipExtraction: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 500));
        found = (await ev(rt, FIND_INPUT)) as typeof found;
      }
      if (found && found.kind === "input" && found.selector) {
        const q = "hello world";
        await rt.actBatch([{ type: "fill", selector: found.selector, value: q }], { skipExtraction: true }).catch(() => {});
        const readProp = found.valueHost ? "el.value" : "el.textContent";
        const back = (await ev(rt, `const el=document.querySelector(${JSON.stringify(found.selector)}); return el? ${readProp}: null;`)) as string | null;
        if (back === q) {
          rep.steps.push(`type ${found.selector} ok`);
        } else if (found.valueHost) {
          // A standard <input>/<textarea> that won't hold typed text is an engine defect.
          engine("fill-no-hold", `${found.selector} read="${String(back).slice(0, 20)}"`);
        } else {
          rep.notes.push(`contenteditable type read="${String(back).slice(0, 16)}"`);
        }
      } else {
        rep.notes.push("no text input");
      }
    }

    // --- final liveness ---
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

// Per-site hard cap: a single site must never block the whole sweep. If it
// exceeds this, that itself is a defect signal (pathological slowness).
const SITE_HARD_CAP_MS = 90_000;

async function pool<T extends string>(
  items: T[],
  n: number,
  fn: (t: T) => Promise<SiteReport>,
): Promise<SiteReport[]> {
  const out: SiteReport[] = [];
  let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const idx = i++;
      const url = items[idx];
      const t0 = Date.now();
      const timeout = new Promise<SiteReport>((resolve) =>
        setTimeout(
          () =>
            resolve({
              url,
              finalUrl: url,
              blocked: false,
              engine: [{ kind: "engine", tag: "site-hang", detail: `exceeded ${SITE_HARD_CAP_MS}ms` }],
              notes: [],
              steps: ["HARD-CAP timeout"],
            }),
          SITE_HARD_CAP_MS,
        ),
      );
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
  const args = process.argv.slice(2);
  let urls = SITES;
  const dashIdx = args.indexOf("--");
  if (dashIdx >= 0 && args.length > dashIdx + 1) {
    urls = args.slice(dashIdx + 1);
  } else if (args[0] && /^https?:/.test(args[0])) {
    urls = args.filter((a) => /^https?:/.test(a));
  } else if (args[1]) {
    urls = readFileSync(args[1], "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    if (args[0]) urls = urls.slice(0, Number(args[0]));
  } else if (args[0]) {
    urls = SITES.slice(0, Number(args[0]));
  }
  const conc = Number(process.env.CONC ?? 3);

  const reports = await pool(urls, conc, (u) => runSite(baseUrl, u));

  let engineSites = 0, blocked = 0, clean = 0;
  const engineList: string[] = [];
  const slowList: string[] = [];
  for (const r of reports) {
    if (r.engine.length) { engineSites++; engineList.push(`${r.url}  ${r.engine.map((e) => `[!${e.tag}:${e.detail}]`).join(" ")}`); }
    else if (r.blocked) blocked++; else clean++;
    if ((r.wallMs ?? 0) > 25_000) slowList.push(`${r.url} (${r.wallMs}ms)`);
  }
  console.log(`\nSUMMARY: ${reports.length} sites | clean=${clean} blocked=${blocked} ENGINE-DEFECTS=${engineSites}`);
  if (engineList.length) {
    console.log("ENGINE DEFECT SITES:");
    for (const u of engineList) console.log("  " + u);
  }
  if (slowList.length) {
    console.log("SLOW SITES (>25s wall):");
    for (const u of slowList) console.log("  " + u);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
