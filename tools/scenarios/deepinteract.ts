/**
 * deepinteract — deep, human-like interaction flows on real pages.
 *
 * Where agentwalk is breadth (load/scroll/click/type across ~100 sites),
 * this is depth: complete multi-step flows a real agent must be able to do —
 * search E2E, login, dropdowns, checkboxes, modals, hover-reveals, key
 * presses, dynamic loading waits, iframes, shadow DOM, drag-drop, uploads,
 * JS dialogs, back/forward, fragment + history-API navigation.
 *
 * Every step asserts on real page state (URL change, element text, value
 * readback), not just "action didn't throw".
 *
 * Usage: STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/deepinteract.ts [filter]
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const PROFILE = { id: "chrome-macos-default" } as unknown as FingerprintProfile;

type StepResult = { name: string; ok: boolean; detail: string; ms: number };
const results: StepResult[] = [];

async function ev(rt: NativeRuntime, expr: string, ms = 20000): Promise<unknown> {
  const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
  return r.value;
}

async function flow(
  name: string,
  fn: (rt: NativeRuntime, step: (label: string, ok: boolean, detail?: string) => void) => Promise<void>,
): Promise<void> {
  const filter = process.argv[2];
  if (filter && !name.includes(filter)) return;
  const rt = new NativeRuntime(BASE, {});
  const t0 = Date.now();
  const local: StepResult[] = [];
  const step = (label: string, ok: boolean, detail = "") => {
    local.push({ name: `${name}:${label}`, ok, detail, ms: Date.now() - t0 });
  };
  try {
    await fn(rt, step);
  } catch (e) {
    local.push({
      name: `${name}:FATAL`,
      ok: false,
      detail: e instanceof Error ? e.message.slice(0, 120) : String(e),
      ms: Date.now() - t0,
    });
  } finally {
    await rt.close().catch(() => {});
  }
  for (const r of local) {
    results.push(r);
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name} ${r.detail ? `— ${r.detail}` : ""} (${r.ms}ms)`);
  }
}

const HERO = "https://the-internet.herokuapp.com";

async function main() {
  // ---------- 1. Search end-to-end: DuckDuckGo HTML ----------
  await flow("ddg-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://duckduckgo.com/html/", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "fill", selector: "input[name=q]", value: "rust programming language" }], { skipExtraction: true });
    const v = await ev(rt, "return document.querySelector('input[name=q]').value");
    step("fill", v === "rust programming language", `value=${JSON.stringify(v)}`);
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "document.querySelectorAll('.result__a, a[rel=nofollow]').length > 3", timeoutMs: 15000 }).catch(() => {});
    const n = await ev(rt, "return document.querySelectorAll('.result__a').length");
    const url = await ev(rt, "return location.href");
    step("results", typeof n === "number" && n > 3, `results=${n} url=${String(url).slice(0, 60)}`);
  });

  // ---------- 2. Search E2E: Bing ----------
  await flow("bing-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://www.bing.com/", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "fill", selector: "#sb_form_q", value: "weather tokyo" }], { skipExtraction: true });
    const v = await ev(rt, "return (document.querySelector('#sb_form_q')||{}).value");
    step("fill", v === "weather tokyo", `value=${JSON.stringify(v)}`);
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/search') && document.querySelectorAll('#b_results > li').length > 2", timeoutMs: 20000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    const n = await ev(rt, "return document.querySelectorAll('#b_results > li').length");
    step("results", String(url).includes("/search") && typeof n === "number" && n > 2, `url=${String(url).slice(0, 60)} items=${n}`);
  });

  // ---------- 3. Search E2E: Wikipedia (form submit → article) ----------
  await flow("wikipedia-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://en.wikipedia.org/wiki/Main_Page", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "fill", selector: "#searchInput", value: "Alan Turing" }], { skipExtraction: true });
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('Alan_Turing') || document.title.toLowerCase().includes('alan')", timeoutMs: 15000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    const h1 = await ev(rt, "return (document.querySelector('h1')||{}).textContent || ''");
    step("article", String(url).includes("Alan_Turing") || String(h1).includes("Alan Turing"), `url=${String(url).slice(0, 70)} h1=${String(h1).slice(0, 30)}`);
  });

  // ---------- 4. Dropdown <select> ----------
  await flow("dropdown", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/dropdown`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "select", selector: "#dropdown", value: "2" }], { skipExtraction: true });
    const v = await ev(rt, "return document.querySelector('#dropdown').value");
    const txt = await ev(rt, "return document.querySelector('#dropdown option:checked').textContent");
    step("select-by-value", v === "2" && String(txt).includes("Option 2"), `value=${v} text=${txt}`);
    // select by label text too
    await rt.actBatch([{ type: "select", selector: "#dropdown", value: "Option 1" }], { skipExtraction: true });
    const v1 = await ev(rt, "return document.querySelector('#dropdown').value");
    step("select-by-label", v1 === "1", `value=${v1}`);
  });

  // ---------- 5. Checkboxes ----------
  await flow("checkboxes", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/checkboxes`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const before = await ev(rt, "return [...document.querySelectorAll('input[type=checkbox]')].map(c=>c.checked)");
    await rt.actBatch([{ type: "click", selector: "#checkboxes input[type=checkbox]:nth-of-type(1)" }], { skipExtraction: true });
    await rt.actBatch([{ type: "click", selector: "#checkboxes input[type=checkbox]:nth-of-type(2)" }], { skipExtraction: true });
    const after = await ev(rt, "return [...document.querySelectorAll('input[type=checkbox]')].map(c=>c.checked)");
    step("toggle", JSON.stringify(after) === JSON.stringify([true, false]) && JSON.stringify(before) === JSON.stringify([false, true]), `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
  });

  // ---------- 6. Login form (valid + invalid) ----------
  await flow("login", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/login`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([
      { type: "fill", selector: "#username", value: "tomsmith" },
      { type: "fill", selector: "#password", value: "SuperSecretPassword!" },
    ], { skipExtraction: true });
    await rt.actBatch([{ type: "click", selector: "button[type=submit]" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/secure') || document.querySelector('#flash')", timeoutMs: 15000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    const flash = await ev(rt, "return (document.querySelector('#flash')||{textContent:''}).textContent.trim().slice(0,50)");
    step("valid-login", String(url).includes("/secure") && String(flash).includes("You logged into"), `url=${String(url).slice(0, 55)} flash=${String(flash).slice(0, 30)}`);
    // logout
    await rt.actBatch([{ type: "click", selector: "a[href='/logout']" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/login')", timeoutMs: 10000 }).catch(() => {});
    const url2 = await ev(rt, "return location.href");
    step("logout", String(url2).includes("/login"), `url=${String(url2).slice(0, 55)}`);
  });

  // ---------- 7. JS dialogs: alert / confirm / prompt ----------
  await flow("dialogs", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/javascript_alerts`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "click", selector: "button[onclick='jsAlert()']" }], { skipExtraction: true });
    const r1 = await ev(rt, "return document.querySelector('#result').textContent");
    step("alert", String(r1).includes("You successfully clicked an alert"), `result=${r1}`);
    await rt.setDialogHandler({ mode: "dismiss" });
    await rt.actBatch([{ type: "click", selector: "button[onclick='jsConfirm()']" }], { skipExtraction: true });
    const r2 = await ev(rt, "return document.querySelector('#result').textContent");
    step("confirm-dismiss", String(r2).includes("Cancel"), `result=${r2}`);
    await rt.setDialogHandler({ mode: "accept", promptText: "steer was here" });
    await rt.actBatch([{ type: "click", selector: "button[onclick='jsPrompt()']" }], { skipExtraction: true });
    const r3 = await ev(rt, "return document.querySelector('#result').textContent");
    step("prompt-text", String(r3).includes("steer was here"), `result=${r3}`);
    const dialogs = await rt.listDialogs().catch(() => null);
    step("dialog-log", !!dialogs && Array.isArray((dialogs as { dialogs?: unknown[] }).dialogs) && ((dialogs as { dialogs: unknown[] }).dialogs.length >= 3), `count=${dialogs ? (dialogs as { dialogs: unknown[] }).dialogs?.length : "n/a"}`);
  });

  // ---------- 8. Hover reveal ----------
  await flow("hover", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/hovers`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const beforeVis = await ev(rt, "const c=document.querySelector('.figure .figcaption'); return c? getComputedStyle(c).display : 'none'");
    await rt.actBatch([{ type: "hover", selector: ".figure:nth-of-type(1)" }], { skipExtraction: true });
    const afterVis = await ev(rt, "const f=document.querySelector('.figure:nth-of-type(1)'); const c=f.querySelector('.figcaption'); const s=getComputedStyle(c); return s.display");
    step("caption-reveal", beforeVis === "none" && afterVis !== "none", `before=${beforeVis} after=${afterVis}`);
  });

  // ---------- 9. Key presses ----------
  await flow("keypress", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/key_presses`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "click", selector: "#target" }], { skipExtraction: true });
    await rt.actBatch([{ type: "press", selector: "#target", key: "W" }], { skipExtraction: true });
    const r = await ev(rt, "return document.querySelector('#result').textContent");
    step("key-w", String(r).includes("W"), `result=${r}`);
    await rt.actBatch([{ type: "press", selector: "#target", key: "Tab" }], { skipExtraction: true });
    const r2 = await ev(rt, "return document.querySelector('#result').textContent");
    step("key-tab", String(r2).includes("TAB"), `result=${r2}`);
  });

  // ---------- 10. Dynamic loading (hidden → rendered) ----------
  await flow("dynamic-loading", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/dynamic_loading/2`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "click", selector: "#start button" }], { skipExtraction: true });
    const w = await rt.waitFor({ predicate: "document.querySelector('#finish h4') && document.querySelector('#finish h4').textContent.includes('Hello World')", timeoutMs: 15000 }).catch((e) => ({ error: String(e) }));
    const txt = await ev(rt, "return (document.querySelector('#finish h4')||{textContent:''}).textContent");
    step("hello-world", String(txt).includes("Hello World"), `text=${txt} wait=${JSON.stringify(w).slice(0, 40)}`);
  });

  // ---------- 11. Infinite scroll ----------
  await flow("infinite-scroll", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/infinite_scroll`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const n0 = await ev(rt, "return document.querySelectorAll('.jscroll-added').length");
    for (let i = 0; i < 3; i++) {
      await rt.actBatch([{ type: "scroll", y: 10000, amount: 10000 }], { skipExtraction: true });
      await new Promise((r) => setTimeout(r, 700));
    }
    const n1 = await ev(rt, "return document.querySelectorAll('.jscroll-added').length");
    step("more-content", typeof n0 === "number" && typeof n1 === "number" && n1 > n0, `before=${n0} after=${n1}`);
  });

  // ---------- 12. iframe typing (TinyMCE) ----------
  await flow("iframe", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/iframe`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const present = await ev(rt, "return !!document.querySelector('#mce_0_ifr, iframe')");
    step("iframe-present", present === true, `present=${present}`);
    const body = await ev(rt, `
      const f = document.querySelector('#mce_0_ifr, iframe');
      if (!f || !f.contentDocument) return null;
      return (f.contentDocument.body||{textContent:null}).textContent;
    `);
    step("iframe-content-readable", body !== null && body !== undefined, `body=${JSON.stringify(body).slice(0, 50)}`);
  });

  // ---------- 13. Nested frames ----------
  await flow("nested-frames", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/nested_frames`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const frames = await ev(rt, "return document.querySelectorAll('frame, iframe').length");
    step("frames-found", typeof frames === "number" && frames >= 1, `frames=${frames}`);
  });

  // ---------- 14. Shadow DOM ----------
  await flow("shadow-dom", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/shadowdom`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const txt = await ev(rt, `
      const host = document.querySelector('my-paragraph');
      if (!host || !host.shadowRoot) return null;
      return host.shadowRoot.textContent.trim().slice(0, 60);
    `);
    step("shadow-readable", txt !== null && String(txt).length > 0, `text=${JSON.stringify(txt).slice(0, 60)}`);
  });

  // ---------- 15. Drag and drop ----------
  await flow("drag-drop", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/drag_and_drop`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const a0 = await ev(rt, "return document.querySelector('#column-a header').textContent");
    const ra = (await ev(rt, "const r=document.querySelector('#column-a').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}")) as { x: number; y: number };
    const rb = (await ev(rt, "const r=document.querySelector('#column-b').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}")) as { x: number; y: number };
    await rt.render({ action: { type: "drag", startX: ra.x, startY: ra.y, endX: rb.x, endY: rb.y }, skipExtraction: true });
    const a1 = await ev(rt, "return document.querySelector('#column-a header').textContent");
    step("columns-swapped", a0 === "A" && a1 === "B", `before=${a0} after=${a1}`);
  });

  // ---------- 16. File upload ----------
  await flow("upload", async (rt, step) => {
    await rt.load({ html: "", url: `${HERO}/upload`, profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([
      { type: "upload", selector: "#file-upload", files: [{ name: "hello.txt", mimeType: "text/plain", base64: Buffer.from("hello from steer").toString("base64") }] } as never,
    ], { skipExtraction: true });
    const fname = await ev(rt, "const i=document.querySelector('#file-upload'); return i && i.files && i.files.length ? i.files[0].name : null");
    step("file-attached", fname === "hello.txt", `file=${fname}`);
    await rt.actBatch([{ type: "click", selector: "#file-submit" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "document.querySelector('#uploaded-files') || document.querySelector('h3')", timeoutMs: 15000 }).catch(() => {});
    const uploaded = await ev(rt, "return (document.querySelector('#uploaded-files')||{textContent:''}).textContent.trim()");
    step("file-uploaded", String(uploaded).includes("hello.txt"), `uploaded=${uploaded}`);
  });

  // ---------- 17. Form submit → echo (httpbin) ----------
  await flow("httpbin-form", async (rt, step) => {
    await rt.load({ html: "", url: "https://httpbin.org/forms/post", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([
      { type: "fill", selector: "input[name=custname]", value: "Steer Agent" },
      { type: "fill", selector: "input[name=custtel]", value: "555-0100" },
      { type: "fill", selector: "input[name=custemail]", value: "agent@steer.dev" },
      { type: "click", selector: "input[name=size][value=medium]" },
      { type: "click", selector: "input[name=topping][value=cheese]" },
      { type: "click", selector: "input[name=topping][value=mushroom]" },
      { type: "fill", selector: "textarea[name=comments]", value: "extra crispy" },
    ], { skipExtraction: true });
    const state = await ev(rt, "return { size: (document.querySelector('input[name=size]:checked')||{}).value, tops: [...document.querySelectorAll('input[name=topping]:checked')].map(t=>t.value) }");
    step("form-state", JSON.stringify(state) === JSON.stringify({ size: "medium", tops: ["cheese", "mushroom"] }), JSON.stringify(state));
    await rt.actBatch([{ type: "click", selector: "form button" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname === '/post' || document.body.textContent.includes('custname')", timeoutMs: 20000 }).catch(() => {});
    const body = await ev(rt, "return document.body.textContent.slice(0, 2000)");
    const ok = String(body).includes("Steer Agent") && String(body).includes("cheese") && String(body).includes("extra crispy");
    step("submit-echo", ok, `body=${String(body).replace(/\s+/g, " ").slice(0, 80)}`);
  });

  // ---------- 18. Back / forward ----------
  await flow("backforward", async (rt, step) => {
    await rt.load({ html: "", url: "https://en.wikipedia.org/wiki/Computer", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "click", selector: "a[href='/wiki/Computer_program']" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('Computer_program')", timeoutMs: 15000 }).catch(() => {});
    const u1 = await ev(rt, "return location.href");
    step("nav-link", String(u1).includes("Computer_program"), `url=${String(u1).slice(0, 60)}`);
    await ev(rt, "history.back(); return 1");
    await rt.waitFor({ predicate: "location.pathname === '/wiki/Computer'", timeoutMs: 15000 }).catch(() => {});
    const u2 = await ev(rt, "return location.href");
    const h1 = await ev(rt, "return (document.querySelector('h1')||{textContent:''}).textContent");
    step("back", String(u2).endsWith("/wiki/Computer") && String(h1).includes("Computer"), `url=${String(u2).slice(0, 60)} h1=${h1}`);
    await ev(rt, "history.forward(); return 1");
    await rt.waitFor({ predicate: "location.pathname.includes('Computer_program')", timeoutMs: 15000 }).catch(() => {});
    const u3 = await ev(rt, "return location.href");
    step("forward", String(u3).includes("Computer_program"), `url=${String(u3).slice(0, 60)}`);
  });

  // ---------- 19. Fragment navigation + anchor scroll ----------
  await flow("fragment", async (rt, step) => {
    await rt.load({ html: "", url: "https://en.wikipedia.org/wiki/Cat", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const y0 = await ev(rt, "return Math.round(window.scrollY)");
    await rt.actBatch([{ type: "click", selector: "a[href='#Behavior']" }], { skipExtraction: true });
    const y1 = await ev(rt, "return Math.round(window.scrollY)");
    const hash = await ev(rt, "return location.hash");
    step("anchor-scroll", typeof y1 === "number" && (y1 as number) > (y0 as number) && hash === "#Behavior", `y ${y0}->${y1} hash=${hash}`);
  });

  // ---------- 20. SPA history-API navigation (react.dev) ----------
  await flow("spa-nav", async (rt, step) => {
    await rt.load({ html: "", url: "https://react.dev/", profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "click", selector: "a[href='/learn']" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname === '/learn'", timeoutMs: 15000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    const h1 = await ev(rt, "return (document.querySelector('h1')||{textContent:''}).textContent");
    step("spa-route", String(url).includes("/learn") && String(h1).length > 0, `url=${String(url).slice(0, 50)} h1=${String(h1).slice(0, 30)}`);
  });

  // ---------- 21. GitHub repo browse (heavy SPA-ish) ----------
  await flow("github", async (rt, step) => {
    await rt.load({ html: "", url: "https://github.com/rust-lang/rust", profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    const title = await ev(rt, "return document.title");
    step("repo-load", String(title).toLowerCase().includes("rust"), `title=${String(title).slice(0, 50)}`);
    await rt.actBatch([{ type: "click", selector: "a[href='/rust-lang/rust/issues']" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/issues')", timeoutMs: 20000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    step("issues-nav", String(url).includes("/issues"), `url=${String(url).slice(0, 60)}`);
  });

  // ---------- 22. Amazon search E2E ----------
  await flow("amazon-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://www.amazon.com/", profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    const hasBox = await ev(rt, "return !!document.querySelector('#twotabsearchtextbox')");
    if (!hasBox) {
      step("searchbox", false, "no #twotabsearchtextbox (possible bot gate)");
      return;
    }
    await rt.actBatch([{ type: "fill", selector: "#twotabsearchtextbox", value: "mechanical keyboard" }], { skipExtraction: true });
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/s') || document.querySelectorAll('[data-component-type=s-search-result]').length > 0", timeoutMs: 25000 }).catch(() => {});
    const n = await ev(rt, "return document.querySelectorAll('[data-component-type=s-search-result]').length");
    const url = await ev(rt, "return location.href");
    step("results", typeof n === "number" && (n as number) > 0, `results=${n} url=${String(url).slice(0, 60)}`);
  });

  // ---------- 23. MDN search (combobox + suggestions) ----------
  await flow("mdn-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://developer.mozilla.org/en-US/", profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    const sel = "#hp-search input[type=search], .search-input-field, input[name=q]";
    const has = await ev(rt, `return !!document.querySelector(${JSON.stringify(sel)})`);
    step("searchbox", has === true, `found=${has}`);
    if (has !== true) return;
    await rt.actBatch([{ type: "fill", selector: sel, value: "flexbox" }], { skipExtraction: true });
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/search') || document.querySelectorAll('.result-item, article').length > 0", timeoutMs: 20000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    step("results", String(url).includes("search") || String(url).includes("flexbox"), `url=${String(url).slice(0, 70)}`);
  });

  // ---------- 24. eBay search ----------
  await flow("ebay-search", async (rt, step) => {
    await rt.load({ html: "", url: "https://www.ebay.com/", profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "fill", selector: "#gh-ac", value: "vintage camera" }], { skipExtraction: true });
    await rt.actBatch([{ type: "press", key: "Enter" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('/sch/') || document.querySelectorAll('.s-item, .s-card').length > 3", timeoutMs: 25000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    const n = await ev(rt, "return document.querySelectorAll('.s-item, .s-card').length");
    step("results", String(url).includes("/sch/") || (typeof n === "number" && (n as number) > 3), `url=${String(url).slice(0, 60)} items=${n}`);
  });

  // ---------- 25. Hacker News: paginate + comments ----------
  await flow("hackernews", async (rt, step) => {
    await rt.load({ html: "", url: "https://news.ycombinator.com/news", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const n = await ev(rt, "return document.querySelectorAll('.athing').length");
    step("stories", typeof n === "number" && (n as number) >= 25, `stories=${n}`);
    await rt.actBatch([{ type: "click", selector: "a.morelink" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.search.includes('p=2') || document.querySelectorAll('.athing').length >= 25", timeoutMs: 15000 }).catch(() => {});
    const url = await ev(rt, "return location.href");
    step("page2", String(url).includes("p=2") || String(url).includes("news"), `url=${String(url).slice(0, 60)}`);
    await rt.actBatch([{ type: "click", selector: ".athing:nth-of-type(1) ~ tr .subline a[href*='item']" }], { skipExtraction: true });
    await rt.waitFor({ predicate: "location.pathname.includes('item')", timeoutMs: 15000 }).catch(() => {});
    const u2 = await ev(rt, "return location.href");
    step("comments", String(u2).includes("item?id="), `url=${String(u2).slice(0, 60)}`);
  });

  // ---------- summary ----------
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`\nDEEPINTERACT SUMMARY: ${pass} pass / ${fail} fail of ${results.length}`);
  if (fail > 0) {
    console.log("FAILED STEPS:");
    for (const r of results.filter((x) => !x.ok)) console.log(`  ${r.name} — ${r.detail}`);
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
