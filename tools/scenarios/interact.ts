/**
 * Agent interaction harness. For each URL it acts like an AI agent:
 *   1. load        - navigate, record title + interactable counts
 *   2. scroll      - scroll down, verify the page actually scrolled
 *   3. click       - click a same-origin content link, verify navigation
 *   4. search/type - type into a search/text input, submit, verify change
 *
 * Each step is independently pass/fail with a reason. The goal is to surface
 * functional breakage (dead links, inert inputs, scroll that does nothing),
 * not pixel layout. Usage:
 *   STEER_URL=... npx tsx tools/scenarios/interact.ts [url ...]
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const DEFAULT_URLS = [
  "https://news.ycombinator.com/news",
  "https://news.ycombinator.com/item?id=1",
  "https://en.wikipedia.org/wiki/JavaScript",
  "https://en.wikipedia.org/wiki/World_War_II",
  "https://www.wikipedia.org/",
  "https://lobste.rs/",
  "https://www.rust-lang.org/",
  "https://react.dev/",
  "https://developer.mozilla.org/en-US/docs/Web/CSS",
  "https://www.python.org/",
  "https://pypi.org/project/requests/",
  "https://docs.python.org/3/",
  "https://duckduckgo.com/html/",
  "https://www.bing.com/",
  "https://www.npr.org/",
  "https://www.bbc.com/news",
  "https://arstechnica.com/",
  "https://techcrunch.com/",
  "https://www.theguardian.com/international",
  "https://apnews.com/",
  "https://stackoverflow.com/questions",
  "https://github.com/rust-lang/rust",
  "https://httpbin.org/forms/post",
  "https://www.w3.org/",
  "https://www.debian.org/",
  "https://ubuntu.com/",
  "https://www.apache.org/",
  "https://blog.cloudflare.com/",
  "https://caniuse.com/",
  "https://tailwindcss.com/docs/installation",
  "https://flask.palletsprojects.com/en/stable/quickstart/",
  "https://docs.djangoproject.com/en/stable/intro/tutorial01/",
  "https://nodejs.org/en",
  "https://go.dev/",
  "https://kubernetes.io/",
  "https://www.docker.com/",
  "https://stripe.com/",
  "https://vercel.com/",
  "https://www.mozilla.org/en-US/",
  "https://www.imdb.com/",
  "https://www.wikihow.com/Main-Page",
  "https://www.merriam-webster.com/",
  "https://dictionary.cambridge.org/",
  "https://www.gov.uk/",
  "https://www.nasa.gov/",
  "https://www.who.int/",
  "https://www.espn.com/",
  "https://www.nytimes.com/",
  "https://www.cnn.com/",
  "https://old.reddit.com/",
  "https://www.amazon.com/",
  "https://www.ebay.com/",
  "https://www.etsy.com/",
  "https://www.yelp.com/",
  "https://www.craigslist.org/",
];

type StepResult = { step: string; ok: boolean; info: string };

const ev = async (rt: NativeRuntime, expr: string): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};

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

// Probe page for the best search/text input; returns a stable selector or
// null. Covers <input>/<textarea> AND contenteditable / role=textbox|searchbox
// surfaces (Bing Copilot, React rich editors) — agents must type into those
// too, and they expose text via textContent rather than .value.
const FIND_INPUT = `
  const cssEscape = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
  // Mirror the engine's selector rule: a React useId / Radix id (e.g. ':R1sq8q6:')
  // is volatile across re-renders, so prefer a stable id, then name/aria-label,
  // and only fall back to an escaped volatile id as a last resort. This keeps
  // the harness a faithful proxy for what an agent receives from observations.
  const stableId = (id) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id);
  const sel = (el) => {
    if (el.id && stableId(el.id)) return '#' + el.id;
    if (el.name) return el.tagName.toLowerCase() + '[name="' + el.name + '"]';
    if (el.getAttribute('aria-label')) return el.tagName.toLowerCase() + '[aria-label="' + el.getAttribute('aria-label').replace(/"/g,'\\\\"') + '"]';
    if (el.id) return '#' + cssEscape(el.id);
    return null;
  };
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 8; };
  const editable = (el) => el.isContentEditable || ['textbox','searchbox','combobox'].includes((el.getAttribute('role')||'').toLowerCase());
  const inputs = [...document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"]')];
  const score = (el) => {
    const t = (el.type || 'text').toLowerCase();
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
  // valueHost: <input>/<textarea> expose typed text via .value even when they
  // carry role=combobox/searchbox; only true contenteditable surfaces use
  // textContent. Misclassifying a combobox <input> as contenteditable makes a
  // successful fill read back as empty (false negative).
  return best ? { selector: sel(best), type: (best.type||'text'), name: best.name||'', ph: best.placeholder||'', editable: editable(best), valueHost: (best.tagName === 'INPUT' || best.tagName === 'TEXTAREA') } : null;
`;

async function runSite(baseUrl: string, url: string): Promise<StepResult[]> {
  const steps: StepResult[] = [];
  const rt = new NativeRuntime(baseUrl, {});
  try {
    const res = await rt.load({
      html: "",
      url,
      profile: PROFILE,
      timeout: 45_000,
      scriptTimeout: 0,
    });
    const links = res.links ?? [];
    const forms = res.forms ?? [];
    const interactables = res.interactables ?? [];
    const pageLoc = ((await ev(rt, "return location.href")) as string) || res.url || url;
    steps.push({
      step: "load",
      ok: (res.title?.length ?? 0) > 0 || links.length > 0 || forms.length > 0 || interactables.length > 5,
      info: `title="${(res.title ?? "").slice(0, 26)}" links=${links.length} forms=${forms.length} inter=${interactables.length}`,
    });

    // --- scroll ---
    const beforeY = (await ev(rt, "return Math.round(window.scrollY||document.scrollingElement.scrollTop||0)")) as number;
    await rt.actBatch([{ type: "scroll", y: 700, amount: 700, coordinateOrigin: "viewport" }], { skipExtraction: true });
    const afterY = (await ev(rt, "return Math.round(window.scrollY||document.scrollingElement.scrollTop||0)")) as number;
    const scrollH = (await ev(rt, "return Math.round(document.documentElement.scrollHeight)")) as number;
    const scrollable = scrollH > 760;
    steps.push({
      step: "scroll",
      ok: !scrollable || (typeof afterY === "number" && afterY > (beforeY ?? 0)),
      info: `y ${beforeY}->${afterY} scrollH=${scrollH}`,
    });

    // --- click a same-site content link ---
    const candidate = links.find((l) => {
      const abs = absUrl(l.href || "", pageLoc);
      if (!abs || !abs.startsWith("http")) return false;
      const noHash = abs.split("#")[0];
      return (
        sameSite(abs, pageLoc) &&
        noHash !== pageLoc.split("#")[0] &&
        (l.text || "").trim().length > 1 &&
        !!l.selector
      );
    });
    if (candidate) {
      await rt.actBatch([{ type: "click", selector: candidate.selector }], { skipExtraction: true });
      const newUrl = (await ev(rt, "return location.href")) as string;
      const changed = typeof newUrl === "string" && newUrl.split("#")[0] !== pageLoc.split("#")[0];
      steps.push({
        step: "click",
        ok: changed,
        info: `"${(candidate.text || "").trim().slice(0, 18)}" -> ${changed ? "nav" : "NO nav"} ${String(newUrl).slice(0, 46)}`,
      });
    } else {
      // A form/search landing page legitimately has no content links to
      // click; only flag a failure when the page clearly had links to choose.
      const fewLinks = links.length <= 2;
      steps.push({
        step: "click",
        ok: fewLinks,
        info: fewLinks ? "skip (no links)" : `no same-site link (of ${links.length})`,
      });
    }

    // --- type into a search/text input ---
    const input = (await ev(rt, FIND_INPUT)) as
      | { selector: string; type: string; name: string; ph: string; editable: boolean; valueHost: boolean }
      | null;
    if (input && input.selector) {
      const query = "test query";
      await rt.actBatch([{ type: "fill", selector: input.selector, value: query }], { skipExtraction: true });
      const readProp = input.valueHost ? "el.value" : "el.textContent";
      const readBack = (await ev(
        rt,
        `const el = document.querySelector(${JSON.stringify(input.selector)}); return el ? ${readProp} : null;`,
      )) as string | null;
      const filled = readBack === query;
      // Try submitting via Enter to verify the input is wired into a form/handler.
      const beforeNav = (await ev(rt, "return location.href")) as string;
      await rt.actBatch([{ type: "press", selector: input.selector, key: "Enter" }], { skipExtraction: true });
      const afterNav = (await ev(rt, "return location.href")) as string;
      const navOrChanged = afterNav !== beforeNav;
      steps.push({
        step: "type",
        ok: filled,
        info: `${input.selector} val=${filled ? "set" : `"${readBack}"`}${navOrChanged ? " +submitNav" : ""}`,
      });
    } else {
      steps.push({ step: "type", ok: true, info: "no text input (skip)" });
    }

    return steps;
  } catch (e) {
    steps.push({ step: "fatal", ok: false, info: e instanceof Error ? e.message : String(e) });
    return steps;
  } finally {
    await rt.close().catch(() => {});
  }
}

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const urls = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_URLS;
  let pass = 0;
  let total = 0;
  for (const url of urls) {
    const steps = await runSite(baseUrl, url);
    const line = steps.map((s) => `${s.ok ? "ok" : "XX"} ${s.step}[${s.info}]`).join("  ");
    for (const s of steps) {
      total += 1;
      if (s.ok) pass += 1;
    }
    console.log(`${steps.every((s) => s.ok) ? "PASS" : "FAIL"}  ${url}\n     ${line}`);
  }
  console.log(`\nSUMMARY: ${pass}/${total} steps ok across ${urls.length} sites`);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
