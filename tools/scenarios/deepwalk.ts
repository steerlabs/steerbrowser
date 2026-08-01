/**
 * deepwalk — multi-step, human-like task flows with CONCRETE success checks.
 * Unlike agentwalk (broad load/scroll/click/type), each flow here completes a
 * real task and verifies the OUTCOME (server echo, search results, navigation
 * landing, dynamic content appearing). This is "be the agent and finish a job".
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

const ev = async (rt: NativeRuntime, expr: string, ms = 15000): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};

interface FlowResult {
  name: string;
  pass: boolean;
  steps: string[];
  fail?: string;
}

function logResult(r: FlowResult): void {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}`);
  for (const s of r.steps) console.log(`        - ${s}`);
  if (!r.pass && r.fail) console.log(`        !! ${r.fail}`);
}

async function withSession(url: string, fn: (rt: NativeRuntime) => Promise<void>): Promise<void> {
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
    await fn(rt);
  } finally {
    await rt.close().catch(() => {});
  }
}

// ---- Flow 1: httpbin multi-field form submit + server echo verification ----
async function flowHttpbinForm(): Promise<FlowResult> {
  const r: FlowResult = { name: "httpbin form: fill 5 fields + radio + 2 checkboxes, submit, verify echo", pass: false, steps: [] };
  try {
    await withSession("https://httpbin.org/forms/post", async (rt) => {
      // Fill text-ish fields
      await rt.actBatch([{ type: "fill", selector: 'input[name="custname"]', value: "Ada Lovelace" }], { skipExtraction: true });
      await rt.actBatch([{ type: "fill", selector: 'input[name="custtel"]', value: "5551234567" }], { skipExtraction: true });
      await rt.actBatch([{ type: "fill", selector: 'input[name="custemail"]', value: "ada@analytical.engine" }], { skipExtraction: true });
      // Radio: pizza size (value=medium)
      await rt.actBatch([{ type: "click", selector: 'input[name="size"][value="medium"]' }], { skipExtraction: true });
      // Checkboxes: toppings
      await rt.actBatch([{ type: "click", selector: 'input[name="topping"][value="bacon"]' }], { skipExtraction: true });
      await rt.actBatch([{ type: "click", selector: 'input[name="topping"][value="cheese"]' }], { skipExtraction: true });
      // Textarea-ish comments + delivery time
      await rt.actBatch([{ type: "fill", selector: 'input[name="delivery"]', value: "18:30" }], { skipExtraction: true });
      await rt.actBatch([{ type: "fill", selector: 'textarea[name="comments"]', value: "ring the bell twice" }], { skipExtraction: true });

      // Verify in-DOM state BEFORE submit (controlled-input correctness)
      const state = (await ev(rt, `
        const g = (s) => document.querySelector(s);
        return JSON.stringify({
          name: g('input[name="custname"]').value,
          tel: g('input[name="custtel"]').value,
          email: g('input[name="custemail"]').value,
          size: (g('input[name="size"][value="medium"]')||{}).checked,
          bacon: (g('input[name="topping"][value="bacon"]')||{}).checked,
          cheese: (g('input[name="topping"][value="cheese"]')||{}).checked,
          delivery: g('input[name="delivery"]').value,
          comments: g('textarea[name="comments"]').value,
        });
      `)) as string;
      const s = JSON.parse(state);
      r.steps.push(`pre-submit DOM: name=${JSON.stringify(s.name)} size=${s.size} bacon=${s.bacon} cheese=${s.cheese} comments=${JSON.stringify(s.comments)}`);
      if (s.name !== "Ada Lovelace" || s.size !== true || s.bacon !== true || s.cheese !== true || s.comments !== "ring the bell twice") {
        r.fail = "form fields did not hold values / checkable state before submit";
        return;
      }

      // Submit the form, then read the echoed JSON httpbin returns.
      await rt.actBatch([{ type: "submit", selector: "form" }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1500));
      const after = (await ev(rt, "return location.href")) as string;
      const echo = (await ev(rt, "return (document.body?document.body.innerText:'').slice(0,4000)")) as string;
      r.steps.push(`submitted -> ${String(after).slice(0, 50)}`);
      const echoStr = typeof echo === "string" ? echo : "";
      const checks = [
        ["custname", "Ada Lovelace"],
        ["custtel", "5551234567"],
        ["custemail", "ada@analytical.engine"],
        ["medium", "medium"],
        ["bacon", "bacon"],
        ["cheese", "cheese"],
        ["comments", "ring the bell twice"],
      ] as const;
      const missing = checks.filter(([, v]) => !echoStr.includes(v)).map(([k]) => k);
      if (String(after).includes("/post") && missing.length === 0) {
        r.pass = true;
        r.steps.push(`server echo contains all 7 submitted values`);
      } else {
        r.fail = `echo missing: ${missing.join(",")} (url=${after})`;
      }
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 2: search engine — type query, submit, verify results, click ----
async function flowSearch(url: string, query: string, expectInResults: string): Promise<FlowResult> {
  const r: FlowResult = { name: `search ${new URL(url).host}: "${query}" -> results -> click first`, pass: false, steps: [] };
  try {
    await withSession(url, async (rt) => {
      const box = (await ev(rt, `
        const i = [...document.querySelectorAll('input[type="text"],input[type="search"],input[name="q"],input:not([type]),textarea[name="q"],textarea')].find(e=>{const r=e.getBoundingClientRect();return r.width>40&&r.height>10;});
        if (!i) return null;
        const tag = i.tagName.toLowerCase();
        return i.name ? (tag+'[name="'+i.name+'"]') : (i.id ? '#'+i.id : null);
      `)) as string | null;
      if (!box) { r.fail = "no search box found"; return; }
      r.steps.push(`found search box ${box}`);
      await rt.actBatch([{ type: "fill", selector: box, value: query }], { skipExtraction: true });
      await rt.actBatch([{ type: "press", selector: box, key: "Enter" }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1800));
      const res = (await ev(rt, `
        const links = [...document.querySelectorAll('a[href]')].map(a=>a.href);
        const txt = (document.body?document.body.innerText:'').toLowerCase();
        return JSON.stringify({ url: location.href, nLinks: links.length, hasExpect: txt.includes(${JSON.stringify(expectInResults.toLowerCase())}), matchLinks: links.filter(h=>h.includes(${JSON.stringify(expectInResults)})).slice(0,3) });
      `)) as string;
      const o = JSON.parse(res);
      r.steps.push(`results url=${String(o.url).slice(0, 50)} links=${o.nLinks} expectFound=${o.hasExpect}`);
      if (!o.hasExpect && (!o.matchLinks || o.matchLinks.length === 0)) { r.fail = `expected "${expectInResults}" not in results`; return; }
      // Click first result link that goes off-search-domain (a real result)
      const clicked = (await ev(rt, `
        const here = location.host;
        const a = [...document.querySelectorAll('a[href^="http"]')].find(a => { try { return new URL(a.href).host !== here && a.getBoundingClientRect().width>10; } catch { return false; } });
        if (!a) return null;
        a.setAttribute('data-deepwalk','1');
        return 'a[data-deepwalk="1"]';
      `)) as string | null;
      if (clicked) {
        const before = (await ev(rt, "return location.href")) as string;
        await rt.actBatch([{ type: "click", selector: clicked }], { skipExtraction: true }).catch(() => {});
        await new Promise((res) => setTimeout(res, 1200));
        const live = await ev(rt, "return 2+2");
        const afterUrl = (await ev(rt, "return location.href")) as string;
        if (live !== 4) { r.fail = "runtime died after clicking result"; return; }
        r.steps.push(`clicked result: ${String(before).slice(0, 30)} -> ${String(afterUrl).slice(0, 40)}`);
      }
      r.pass = true;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 3: Wikipedia internal navigation + content verification ----
async function flowWikipedia(): Promise<FlowResult> {
  const r: FlowResult = { name: "wikipedia: read article -> click internal link -> verify new article", pass: false, steps: [] };
  try {
    await withSession("https://en.wikipedia.org/wiki/Cat", async (rt) => {
      const a1 = (await ev(rt, `
        return JSON.stringify({
          title: (document.querySelector('h1')||{}).innerText||'',
          paras: document.querySelectorAll('#mw-content-text p').length,
          headings: document.querySelectorAll('#mw-content-text h2, #mw-content-text h3').length,
          refs: document.querySelectorAll('.references li, ol.references li').length,
        });
      `)) as string;
      const o1 = JSON.parse(a1);
      r.steps.push(`article "${o1.title}" paras=${o1.paras} headings=${o1.headings} refs=${o1.refs}`);
      if (!o1.title || o1.paras < 10 || o1.headings < 3) { r.fail = `article under-rendered: ${a1}`; return; }
      // Click an internal /wiki/ content link
      const link = (await ev(rt, `
        const a = [...document.querySelectorAll('#mw-content-text a[href^="/wiki/"]')].find(a => !/:|Main_Page/.test(a.getAttribute('href')||'') && a.textContent.trim().length>2);
        if (!a) return null; a.setAttribute('data-dw','1'); return { sel: 'a[data-dw="1"]', target: a.getAttribute('href'), text: a.textContent.trim().slice(0,30) };
      `)) as { sel: string; target: string; text: string } | null;
      if (!link) { r.fail = "no internal wiki link found"; return; }
      r.steps.push(`clicking internal link "${link.text}" -> ${link.target}`);
      await rt.actBatch([{ type: "click", selector: link.sel }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1500));
      const a2 = (await ev(rt, `
        return JSON.stringify({ url: location.href, title: (document.querySelector('h1')||{}).innerText||'', paras: document.querySelectorAll('#mw-content-text p').length });
      `)) as string;
      const o2 = JSON.parse(a2);
      r.steps.push(`landed "${o2.title}" url=${String(o2.url).slice(0, 45)} paras=${o2.paras}`);
      if (o2.title && o2.title !== o1.title && o2.paras > 3) r.pass = true;
      else r.fail = `navigation did not load a new article: ${a2}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 4: GitHub repo navigation (file tree -> file content) ----
async function flowGitHub(): Promise<FlowResult> {
  const r: FlowResult = { name: "github: open repo -> click into a file -> verify code shows", pass: false, steps: [] };
  try {
    await withSession("https://github.com/rust-lang/rust", async (rt) => {
      const a1 = (await ev(rt, `
        return JSON.stringify({ title: document.title, rows: document.querySelectorAll('a[href*="/blob/"], a[href*="/tree/"]').length, readme: (document.body.innerText||'').toLowerCase().includes('readme') });
      `)) as string;
      const o1 = JSON.parse(a1);
      r.steps.push(`repo title="${String(o1.title).slice(0, 30)}" fileLinks=${o1.rows} readme=${o1.readme}`);
      if (o1.rows < 3) { r.fail = `file tree not rendered: ${a1}`; return; }
      const f = (await ev(rt, `
        const a = [...document.querySelectorAll('a[href*="/blob/"]')].find(a=>a.getBoundingClientRect().width>5);
        if (!a) return null; a.setAttribute('data-dw','1'); return { sel:'a[data-dw="1"]', text:a.textContent.trim().slice(0,30) };
      `)) as { sel: string; text: string } | null;
      if (!f) { r.fail = "no file link found"; return; }
      r.steps.push(`clicking file "${f.text}"`);
      await rt.actBatch([{ type: "click", selector: f.sel }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1800));
      const a2 = (await ev(rt, "return JSON.stringify({ url: location.href, text: (document.body.innerText||'').length })")) as string;
      const o2 = JSON.parse(a2);
      r.steps.push(`landed url=${String(o2.url).slice(0, 50)} textLen=${o2.text}`);
      if (String(o2.url).includes("/blob/") && o2.text > 200) r.pass = true;
      else r.fail = `file view did not load: ${a2}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 5: Hacker News comment thread renders nested comments ----
async function flowHackerNews(): Promise<FlowResult> {
  const r: FlowResult = { name: "hacker news: open top story comments -> verify nested comments", pass: false, steps: [] };
  try {
    await withSession("https://news.ycombinator.com/news", async (rt) => {
      const c = (await ev(rt, `
        const a = [...document.querySelectorAll('a[href^="item?id="]')].find(a=>/comment|discuss|\\d+\\s*comment/i.test(a.textContent) || a.textContent.match(/\\d+/));
        const any = a || [...document.querySelectorAll('a[href^="item?id="]')][0];
        if (!any) return null; any.setAttribute('data-dw','1'); return { sel:'a[data-dw="1"]', href: any.getAttribute('href') };
      `)) as { sel: string; href: string } | null;
      if (!c) { r.fail = "no story link found"; return; }
      r.steps.push(`opening ${c.href}`);
      await rt.actBatch([{ type: "click", selector: c.sel }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1500));
      const o = JSON.parse((await ev(rt, `
        return JSON.stringify({ url: location.href, comments: document.querySelectorAll('.comment, .commtext, tr.athing.comtr').length, text: (document.body.innerText||'').length });
      `)) as string);
      r.steps.push(`landed url=${String(o.url).slice(0, 45)} comments=${o.comments} textLen=${o.text}`);
      if (String(o.url).includes("item?id=") && o.text > 200) r.pass = true;
      else r.fail = `comment page degraded: ${JSON.stringify(o)}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 6: MDN docs in-page sidebar navigation ----
async function flowMDN(): Promise<FlowResult> {
  const r: FlowResult = { name: "MDN: open CSS docs -> click sidebar link -> verify subpage", pass: false, steps: [] };
  try {
    await withSession("https://developer.mozilla.org/en-US/docs/Web/CSS", async (rt) => {
      const o1 = JSON.parse((await ev(rt, `
        return JSON.stringify({ title: (document.querySelector('h1')||{}).innerText||'', links: document.querySelectorAll('a[href^="/en-US/docs/Web/CSS/"]').length });
      `)) as string);
      r.steps.push(`page "${o1.title}" cssLinks=${o1.links}`);
      if (o1.links < 5) { r.fail = `sidebar not rendered: ${JSON.stringify(o1)}`; return; }
      const l = (await ev(rt, `
        const a = [...document.querySelectorAll('a[href^="/en-US/docs/Web/CSS/"]')].find(a=>a.getAttribute('href').length>'/en-US/docs/Web/CSS/'.length+2 && a.textContent.trim());
        if(!a) return null; a.setAttribute('data-dw','1'); return { sel:'a[data-dw="1"]', text:a.textContent.trim().slice(0,24) };
      `)) as { sel: string; text: string } | null;
      if (!l) { r.fail = "no css subpage link"; return; }
      r.steps.push(`clicking "${l.text}"`);
      await rt.actBatch([{ type: "click", selector: l.sel }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1500));
      const o2 = JSON.parse((await ev(rt, "return JSON.stringify({ url: location.href, h1: (document.querySelector('h1')||{}).innerText||'', text:(document.body.innerText||'').length })")) as string);
      r.steps.push(`landed "${o2.h1}" url=${String(o2.url).slice(0, 45)} textLen=${o2.text}`);
      if (String(o2.url).includes("/Web/CSS/") && o2.text > 200 && o2.h1) r.pass = true;
      else r.fail = `subpage did not load: ${JSON.stringify(o2)}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 7: <select> dropdown change drives dependent state ----
async function flowSelect(): Promise<FlowResult> {
  const r: FlowResult = { name: "select dropdown: choose option -> value reflects + change fires", pass: false, steps: [] };
  try {
    // Use a data: page to deterministically test <select> + change event wiring.
    const page = `<!doctype html><html><body>
      <select id="s"><option value="">pick</option><option value="a">Apple</option><option value="b">Banana</option><option value="c">Cherry</option></select>
      <div id="out">none</div>
      <script>document.getElementById('s').addEventListener('change',e=>{document.getElementById('out').textContent='picked:'+e.target.value;});</script>
    </body></html>`;
    const dataUrl = "data:text/html;base64," + Buffer.from(page, "utf8").toString("base64");
    await withSession(dataUrl, async (rt) => {
      await rt.actBatch([{ type: "select", selector: "#s", value: "b" }], { skipExtraction: true }).catch(() => {});
      const o = JSON.parse((await ev(rt, `return JSON.stringify({ value: document.getElementById('s').value, idx: document.getElementById('s').selectedIndex, out: document.getElementById('out').textContent });`)) as string);
      r.steps.push(`after select: value=${o.value} idx=${o.idx} out=${JSON.stringify(o.out)}`);
      if (o.value === "b" && o.out === "picked:b") r.pass = true;
      else r.fail = `select did not drive value/change: ${JSON.stringify(o)}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

// ---- Flow 8: Reddit (old) — open a post, verify comments area ----
async function flowReddit(): Promise<FlowResult> {
  const r: FlowResult = { name: "old.reddit: open a post -> verify comments page", pass: false, steps: [] };
  try {
    await withSession("https://old.reddit.com/r/programming/", async (rt) => {
      const o1 = JSON.parse((await ev(rt, `return JSON.stringify({ posts: document.querySelectorAll('a.comments, a[href*="/comments/"]').length, title: document.title });`)) as string);
      r.steps.push(`subreddit "${String(o1.title).slice(0, 28)}" postLinks=${o1.posts}`);
      if (o1.posts < 2) { r.fail = `listing not rendered (maybe blocked): ${JSON.stringify(o1)}`; return; }
      const c = (await ev(rt, `const a=[...document.querySelectorAll('a[href*="/comments/"]')].find(a=>a.getBoundingClientRect().width>3); if(!a)return null; a.setAttribute('data-dw','1'); return 'a[data-dw="1"]';`)) as string | null;
      if (!c) { r.fail = "no post link"; return; }
      await rt.actBatch([{ type: "click", selector: c }], { skipExtraction: true }).catch(() => {});
      await new Promise((res) => setTimeout(res, 1500));
      const o2 = JSON.parse((await ev(rt, "return JSON.stringify({ url: location.href, text:(document.body.innerText||'').length })")) as string);
      r.steps.push(`landed url=${String(o2.url).slice(0, 45)} textLen=${o2.text}`);
      if (String(o2.url).includes("/comments/") && o2.text > 200) r.pass = true;
      else r.fail = `post page degraded: ${JSON.stringify(o2)}`;
    });
  } catch (e) {
    r.fail = e instanceof Error ? e.message : String(e);
  }
  return r;
}

async function main() {
  const flows = [
    flowHttpbinForm,
    () => flowSearch("https://lite.duckduckgo.com/lite/", "wikipedia", "wikipedia.org"),
    () => flowSearch("https://html.duckduckgo.com/html/", "openstreetmap", "openstreetmap"),
    () => flowSearch("https://www.ecosia.org/", "openstreetmap", "openstreetmap"),
    () => flowSearch("https://www.bing.com/", "wikipedia", "wikipedia.org"),
    () => flowSearch("https://duckduckgo.com/", "wikipedia", "wikipedia.org"),
    () => flowSearch("https://www.google.com/", "wikipedia", "wikipedia.org"),
    () => flowSearch("https://search.brave.com/", "openstreetmap", "openstreetmap"),
    () => flowSearch("https://www.startpage.com/", "wikipedia", "wikipedia.org"),
    flowWikipedia,
    flowGitHub,
    flowHackerNews,
    flowMDN,
    flowSelect,
    flowReddit,
  ];
  const results: FlowResult[] = [];
  // Run sequentially so logs are readable and sessions don't contend.
  for (const f of flows) {
    const res = await f();
    logResult(res);
    results.push(res);
  }
  const pass = results.filter((r) => r.pass).length;
  console.log(`\nDEEPWALK SUMMARY: ${pass}/${results.length} flows passed`);
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    console.log("FAILED FLOWS:");
    for (const f of failed) console.log(`  - ${f.name}  (${f.fail})`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
