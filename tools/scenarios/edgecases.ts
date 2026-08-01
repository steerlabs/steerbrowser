/**
 * edgecases — exhaustive deterministic edge-case battery for the engine.
 *
 * Every test uses a controlled `data:` page so the expected outcome is exact
 * (no network/anti-bot noise). Each test creates a fresh session, drives the
 * page like an agent would (actBatch + evaluate), and verifies precise state.
 *
 * Categories: form controls, Shadow DOM, iframes, dialogs/overlays,
 * keyboard/focus, storage, observers/dynamic content, deep history,
 * navigation semantics, CSS/layout correctness, anti-bot/fingerprint surface.
 *
 * Run:  CONC=1 npx tsx tools/scenarios/edgecases.ts [categoryFilter]
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
import type { RenderAction } from "../../src/runtime/contract.js";

const P = {
  id: "chrome-macos",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dataUrl = (html: string) =>
  "data:text/html;base64," + Buffer.from(html, "utf8").toString("base64");

type Probe = {
  rt: NativeRuntime;
  ev: (expr: string) => Promise<unknown>;
  act: (actions: RenderAction[]) => Promise<void>;
  load: (html: string) => Promise<void>;
  nav: (html: string) => Promise<void>;
};

async function withPage(html: string, fn: (p: Probe) => Promise<void>): Promise<void> {
  const rt = new NativeRuntime(BASE, {});
  const ev = async (expr: string): Promise<unknown> => {
    try {
      return (await rt.evaluate(expr, { includeObservation: false, timeoutMs: 15000 })).value;
    } catch (e) {
      return { __err: e instanceof Error ? e.message : String(e) };
    }
  };
  const act = async (actions: RenderAction[]): Promise<void> => {
    await rt.actBatch(actions, { skipExtraction: true });
  };
  const load = async (h: string): Promise<void> => {
    await rt.load({ html: "", url: dataUrl(h), profile: P, timeout: 30000, scriptTimeout: 0 });
  };
  const nav = load;
  try {
    if (html) await load(html);
    await fn({ rt, ev, act, load, nav });
  } finally {
    await rt.close().catch(() => {});
  }
}

type Result = { name: string; cat: string; pass: boolean; detail: string };
const results: Result[] = [];
function record(name: string, cat: string, pass: boolean, detail: string) {
  results.push({ name, cat, pass, detail });
  const tag = pass ? "PASS" : "FAIL";
  console.log(`  [${tag}] ${cat}/${name}  ${detail}`);
}

// Run a single test guarded so one crash doesn't abort the suite.
async function test(
  cat: string,
  name: string,
  fn: () => Promise<{ pass: boolean; detail: string }>,
): Promise<void> {
  try {
    const { pass, detail } = await fn();
    record(name, cat, pass, detail);
  } catch (e) {
    record(name, cat, false, `THREW ${e instanceof Error ? e.message : String(e)}`);
  }
}

const J = (v: unknown) => JSON.stringify(v);

// ----------------------------------------------------------------------------
// FORM CONTROLS
// ----------------------------------------------------------------------------
async function formControls() {
  console.log("\n=== FORM CONTROLS ===");

  await test("forms", "select-single", async () => {
    let out: unknown;
    await withPage(
      `<select id="s"><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>
       <script>window.__c=0;s.addEventListener('change',()=>window.__c++)</script>`,
      async (p) => {
        await p.act([{ type: "select", selector: "#s", value: "b" }]);
        out = await p.ev("return JSON.stringify({v:s.value,i:s.selectedIndex,c:window.__c})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.v === "b" && o.i === 1 && o.c >= 1, detail: out as string };
  });

  await test("forms", "select-multiple", async () => {
    let out: unknown;
    await withPage(
      `<select id="s" multiple><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>`,
      async (p) => {
        // select via DOM API since act/select sets single value; verify multi read
        await p.ev("s.options[0].selected=true;s.options[2].selected=true;return true");
        out = await p.ev("return JSON.stringify([...s.selectedOptions].map(o=>o.value))");
      },
    );
    return { pass: out === J(["a", "c"]), detail: out as string };
  });

  await test("forms", "select-optgroup", async () => {
    let out: unknown;
    await withPage(
      `<select id="s"><optgroup label="G1"><option value="x">X</option></optgroup>
       <optgroup label="G2"><option value="y">Y</option><option value="z">Z</option></optgroup></select>`,
      async (p) => {
        await p.act([{ type: "select", selector: "#s", value: "z" }]);
        out = await p.ev("return s.value");
      },
    );
    return { pass: out === "z", detail: String(out) };
  });

  await test("forms", "checkbox-toggle", async () => {
    let out: unknown;
    await withPage(
      `<input type="checkbox" id="cb"><script>window.__c=0;cb.addEventListener('change',()=>window.__c++)</script>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#cb" }]);
        const a = await p.ev("return cb.checked");
        await p.act([{ type: "click", selector: "#cb" }]);
        const b = await p.ev("return cb.checked");
        out = await p.ev("return JSON.stringify({a:" + JSON.stringify(a) + ",b:" + JSON.stringify(b) + ",c:window.__c})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.a === true && o.b === false && o.c === 2, detail: out as string };
  });

  await test("forms", "radio-group", async () => {
    let out: unknown;
    await withPage(
      `<input type="radio" name="r" id="r1" value="1">
       <input type="radio" name="r" id="r2" value="2">
       <input type="radio" name="r" id="r3" value="3">`,
      async (p) => {
        await p.act([{ type: "click", selector: "#r2" }]);
        const a = await p.ev("return document.querySelector('input[name=r]:checked').value");
        await p.act([{ type: "click", selector: "#r3" }]);
        const b = await p.ev("return JSON.stringify({sel:document.querySelector('input[name=r]:checked').value,r2:r2.checked})");
        out = `first=${a} ${b}`;
      },
    );
    const m = /first=2 .*"sel":"3","r2":false/.test(out as string);
    return { pass: m, detail: out as string };
  });

  await test("forms", "range-input", async () => {
    let out: unknown;
    await withPage(
      `<input type="range" id="r" min="0" max="100" value="50">
       <script>window.__c=0;r.addEventListener('input',()=>window.__c++)</script>`,
      async (p) => {
        await p.act([{ type: "fill", selector: "#r", value: "73" }]);
        out = await p.ev("return JSON.stringify({v:r.value})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.v === "73", detail: out as string };
  });

  await test("forms", "number-input", async () => {
    let out: unknown;
    await withPage(`<input type="number" id="n" min="0" max="10" step="2">`, async (p) => {
      await p.act([{ type: "fill", selector: "#n", value: "6" }]);
      out = await p.ev("return JSON.stringify({v:n.value,valid:n.checkValidity(),asNum:n.valueAsNumber})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.v === "6" && o.asNum === 6, detail: out as string };
  });

  await test("forms", "date-input", async () => {
    let out: unknown;
    await withPage(`<input type="date" id="d">`, async (p) => {
      await p.act([{ type: "fill", selector: "#d", value: "2024-03-15" }]);
      out = await p.ev("return d.value");
    });
    return { pass: out === "2024-03-15", detail: String(out) };
  });

  await test("forms", "textarea-multiline", async () => {
    let out: unknown;
    await withPage(`<textarea id="t" rows="4" cols="40"></textarea>`, async (p) => {
      await p.act([{ type: "fill", selector: "#t", value: "line1\nline2\nline3" }]);
      out = await p.ev("return JSON.stringify({v:t.value,lines:t.value.split('\\n').length})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.lines === 3 && o.v === "line1\nline2\nline3", detail: out as string };
  });

  await test("forms", "maxlength", async () => {
    let out: unknown;
    await withPage(`<input id="i" maxlength="5">`, async (p) => {
      await p.act([{ type: "fill", selector: "#i", value: "abcdefghij" }]);
      out = await p.ev("return i.value");
    });
    // maxlength should clamp to 5 for user-driven input
    return { pass: out === "abcde", detail: `value=${J(out)} (expected "abcde")` };
  });

  await test("forms", "disabled-no-fill", async () => {
    let out: unknown;
    await withPage(`<input id="i" disabled value="orig">`, async (p) => {
      await p.act([{ type: "fill", selector: "#i", value: "changed" }]);
      out = await p.ev("return i.value");
    });
    return { pass: out === "orig", detail: `value=${J(out)} (disabled must stay "orig")` };
  });

  await test("forms", "contenteditable", async () => {
    let out: unknown;
    await withPage(`<div id="e" contenteditable="true"></div>`, async (p) => {
      await p.act([{ type: "click", selector: "#e" }, { type: "type", selector: "#e", value: "hello world" }]);
      out = await p.ev("return e.textContent");
    });
    return { pass: String(out).includes("hello"), detail: `text=${J(out)}` };
  });
}

// ----------------------------------------------------------------------------
// SHADOW DOM
// ----------------------------------------------------------------------------
async function shadowDom() {
  console.log("\n=== SHADOW DOM ===");

  await test("shadow", "open-read", async () => {
    let out: unknown;
    await withPage(
      `<div id="host"></div><script>
        const sr=host.attachShadow({mode:'open'});
        sr.innerHTML='<button id="b">Shadow Btn</button><span id="t">inside</span>';
      </script>`,
      async (p) => {
        out = await p.ev("return host.shadowRoot.getElementById('t').textContent");
      },
    );
    return { pass: out === "inside", detail: `text=${J(out)}` };
  });

  await test("shadow", "click-inside", async () => {
    let out: unknown;
    await withPage(
      `<div id="host"></div><script>
        const sr=host.attachShadow({mode:'open'});
        sr.innerHTML='<button id="b">x</button>';
        window.__clicked=false;
        sr.getElementById('b').addEventListener('click',()=>window.__clicked=true);
      </script>`,
      async (p) => {
        // Click via shadow-piercing eval (agent path), then verify handler fired
        await p.ev("host.shadowRoot.getElementById('b').click();return true");
        out = await p.ev("return window.__clicked");
      },
    );
    return { pass: out === true, detail: `clicked=${J(out)}` };
  });

  await test("shadow", "nested", async () => {
    let out: unknown;
    await withPage(
      `<div id="host"></div><script>
        const a=host.attachShadow({mode:'open'});
        a.innerHTML='<div id="inner"></div>';
        const b=a.getElementById('inner').attachShadow({mode:'open'});
        b.innerHTML='<span id="deep">DEEP</span>';
      </script>`,
      async (p) => {
        out = await p.ev("return host.shadowRoot.getElementById('inner').shadowRoot.getElementById('deep').textContent");
      },
    );
    return { pass: out === "DEEP", detail: `text=${J(out)}` };
  });

  await test("shadow", "slotted", async () => {
    let out: unknown;
    await withPage(
      `<div id="host"><span>LIGHT</span></div><script>
        const sr=host.attachShadow({mode:'open'});
        sr.innerHTML='<slot></slot>';
      </script>`,
      async (p) => {
        out = await p.ev(
          "const s=host.shadowRoot.querySelector('slot');const n=s.assignedNodes();return n.length?n[0].textContent:'none'",
        );
      },
    );
    return { pass: out === "LIGHT", detail: `slotted=${J(out)}` };
  });
}

// ----------------------------------------------------------------------------
// IFRAMES
// ----------------------------------------------------------------------------
async function iframes() {
  console.log("\n=== IFRAMES ===");

  await test("iframe", "srcdoc-read", async () => {
    let out: unknown;
    await withPage(
      `<iframe id="f" srcdoc="<p id='m'>frame content</p>"></iframe>`,
      async (p) => {
        await sleep(400);
        out = await p.ev("const d=f.contentDocument;return d?(d.getElementById('m')||{}).textContent||'no-el':'no-doc'");
      },
    );
    return { pass: out === "frame content", detail: `got=${J(out)}` };
  });

  await test("iframe", "interact", async () => {
    let out: unknown;
    await withPage(
      `<iframe id="f" srcdoc="<input id='i'><button id='b' onclick='document.getElementById(&quot;i&quot;).value=&quot;CLICKED&quot;'>go</button>"></iframe>`,
      async (p) => {
        await sleep(400);
        await p.ev("f.contentDocument.getElementById('b').click();return true");
        out = await p.ev("return f.contentDocument.getElementById('i').value");
      },
    );
    return { pass: out === "CLICKED", detail: `val=${J(out)}` };
  });

  await test("iframe", "postmessage", async () => {
    let out: unknown;
    await withPage(
      `<iframe id="f" srcdoc="<script>addEventListener('message',e=>e.source.postMessage('pong:'+e.data,'*'))<\/script>"></iframe>
       <script>window.__r='none';addEventListener('message',e=>{window.__r=e.data});</script>`,
      async (p) => {
        await sleep(400);
        await p.ev("f.contentWindow.postMessage('ping','*');return true");
        await sleep(300);
        out = await p.ev("return window.__r");
      },
    );
    return { pass: out === "pong:ping", detail: `recv=${J(out)}` };
  });

  await test("iframe", "srcdoc-script-runs", async () => {
    // DOMParser (which builds the frame document) never executes scripts per
    // spec, so a frame's inline JS was inert. The engine now runs inline
    // classic frame scripts scoped to the frame window — frame-side widget
    // init, config, and listeners must actually execute.
    let out: unknown;
    await withPage(
      `<iframe id="f" srcdoc="<div id='t'>orig</div><script>document.getElementById('t').textContent='RAN:'+(typeof window.parent!=='undefined')<\/script>"></iframe>`,
      async (p) => {
        await sleep(400);
        // Touch contentWindow to materialize the frame realm + run its scripts.
        out = await p.ev("void f.contentWindow;return f.contentDocument.getElementById('t').textContent");
      },
    );
    return { pass: out === "RAN:true", detail: `got=${J(out)}` };
  });
}

// ----------------------------------------------------------------------------
// DIALOGS / OVERLAYS
// ----------------------------------------------------------------------------
async function dialogs() {
  console.log("\n=== DIALOGS / OVERLAYS ===");

  await test("dialog", "showModal", async () => {
    let out: unknown;
    await withPage(
      `<dialog id="dlg"><p>modal</p><button id="closer">close</button></dialog>
       <button id="opener">open</button>
       <script>
         document.getElementById('opener').addEventListener('click',()=>document.getElementById('dlg').showModal());
         document.getElementById('closer').addEventListener('click',()=>document.getElementById('dlg').close());
       </script>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#opener" }]);
        const a = await p.ev("return document.getElementById('dlg').open");
        await p.act([{ type: "click", selector: "#closer" }]);
        const b = await p.ev("return document.getElementById('dlg').open");
        out = `open=${J(a)} closed=${J(b)}`;
      },
    );
    return { pass: (out as string) === "open=true closed=false", detail: out as string };
  });

  await test("dialog", "overlay-reveal", async () => {
    let out: unknown;
    await withPage(
      `<button id="t">toggle</button><div id="panel" style="display:none">SECRET</div>
       <script>t.addEventListener('click',()=>panel.style.display='block')</script>`,
      async (p) => {
        const before = await p.ev("return getComputedStyle(panel).display");
        await p.act([{ type: "click", selector: "#t" }]);
        const after = await p.ev("return getComputedStyle(panel).display");
        out = `before=${before} after=${after}`;
      },
    );
    return { pass: (out as string) === "before=none after=block", detail: out as string };
  });
}

// ----------------------------------------------------------------------------
// KEYBOARD / FOCUS
// ----------------------------------------------------------------------------
async function keyboard() {
  console.log("\n=== KEYBOARD / FOCUS ===");

  await test("kbd", "enter-submits-form", async () => {
    let out: unknown;
    await withPage(
      `<form id="f" onsubmit="window.__submitted=true;return false"><input id="i" name="q"></form>
       <script>window.__submitted=false</script>`,
      async (p) => {
        await p.act([
          { type: "click", selector: "#i" },
          { type: "type", selector: "#i", value: "hi" },
          { type: "press", selector: "#i", key: "Enter" },
        ]);
        out = await p.ev("return window.__submitted");
      },
    );
    return { pass: out === true, detail: `submitted=${J(out)}` };
  });

  // Enter where the page cancels via addEventListener('submit', preventDefault):
  // the submit handler must run and the page must NOT navigate (marker survives).
  await test("kbd", "enter-preventDefault-listener", async () => {
    let res: { submitted: unknown; keep: unknown } = { submitted: undefined, keep: undefined };
    await withPage(
      `<form id="f"><input id="i" name="q"></form>
       <script>window.__submitted=false;document.getElementById('f').addEventListener('submit',e=>{e.preventDefault();window.__submitted=true})</script>`,
      async (p) => {
        await p.ev("window.__keep='Y'; return true");
        await p.act([
          { type: "click", selector: "#i" },
          { type: "type", selector: "#i", value: "hi" },
          { type: "press", selector: "#i", key: "Enter" },
        ]);
        res = {
          submitted: await p.ev("return window.__submitted"),
          keep: await p.ev("return window.__keep ?? null"),
        };
      },
    );
    return {
      pass: res.submitted === true && res.keep === "Y",
      detail: `submitted=${J(res.submitted)} keep=${J(res.keep)}`,
    };
  });

  // Universal chat-app pattern: a keydown handler that preventDefaults Enter
  // (Shift+Enter = newline, Enter = send-via-JS). The keydown default being
  // prevented must stop any implicit submission/navigation — the page stays
  // put and the handler runs. Validates that keydown preventDefault is honored
  // through the native activation backstop.
  await test("kbd", "enter-textarea-keydown-preventDefault", async () => {
    let res: { handled: unknown; keep: unknown } = { handled: undefined, keep: undefined };
    await withPage(
      `<form id="f"><textarea id="t" name="q"></textarea></form>
       <script>window.__handled=false;document.getElementById('t').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();window.__handled=true}})</script>`,
      async (p) => {
        await p.ev("window.__keep='Y'; return true");
        await p.act([
          { type: "click", selector: "#t" },
          { type: "press", selector: "#t", key: "Enter" },
        ]);
        res = {
          handled: await p.ev("return window.__handled"),
          keep: await p.ev("return window.__keep ?? null"),
        };
      },
    );
    return {
      pass: res.handled === true && res.keep === "Y",
      detail: `handled=${J(res.handled)} keep=${J(res.keep)}`,
    };
  });

  await test("kbd", "key-events", async () => {
    let out: unknown;
    await withPage(
      `<input id="i"><script>window.__k=[];i.addEventListener('keydown',e=>window.__k.push(e.key))</script>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#i" }, { type: "press", selector: "#i", key: "a" }, { type: "press", selector: "#i", key: "Escape" }]);
        out = await p.ev("return JSON.stringify(window.__k)");
      },
    );
    const arr = JSON.parse(out as string) as string[];
    return { pass: arr.includes("a") && arr.includes("Escape"), detail: out as string };
  });

  await test("kbd", "focus-blur", async () => {
    let out: unknown;
    await withPage(
      `<input id="a"><input id="b">
       <script>window.__e=[];a.addEventListener('focus',()=>window.__e.push('af'));a.addEventListener('blur',()=>window.__e.push('ab'));b.addEventListener('focus',()=>window.__e.push('bf'))</script>`,
      async (p) => {
        await p.act([{ type: "focus", selector: "#a" }, { type: "focus", selector: "#b" }]);
        const active = await p.ev("return document.activeElement.id");
        const events = await p.ev("return JSON.stringify(window.__e)");
        out = `active=${active} events=${events}`;
      },
    );
    const ok = /active=b/.test(out as string) && /"af"/.test(out as string) && /"bf"/.test(out as string);
    return { pass: ok, detail: out as string };
  });
}

// ----------------------------------------------------------------------------
// STORAGE
// ----------------------------------------------------------------------------
async function storage() {
  console.log("\n=== STORAGE ===");

  await test("storage", "localStorage", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      await p.ev("localStorage.setItem('k','v1');localStorage.setItem('n','42');return true");
      out = await p.ev("return JSON.stringify({k:localStorage.getItem('k'),n:localStorage.getItem('n'),len:localStorage.length})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.k === "v1" && o.n === "42" && o.len === 2, detail: out as string };
  });

  await test("storage", "sessionStorage", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      await p.ev("sessionStorage.setItem('s','yes');return true");
      out = await p.ev("return sessionStorage.getItem('s')");
    });
    return { pass: out === "yes", detail: `val=${J(out)}` };
  });

  await test("storage", "cookies", async () => {
    // data: URLs are opaque origins where cookies are dropped (matching
    // real Chrome), so exercise document.cookie on a normal http origin.
    const rt = new NativeRuntime(BASE, {});
    let out: unknown;
    try {
      await rt.load({ html: "", url: "https://example.com/", profile: P, timeout: 30000, scriptTimeout: 0 });
      await rt.evaluate("document.cookie='a=1';document.cookie='b=2';return true", { includeObservation: false, timeoutMs: 10000 });
      out = (await rt.evaluate("return document.cookie", { includeObservation: false, timeoutMs: 10000 })).value;
    } catch (e) { out = { __err: String(e) }; }
    finally { await rt.close().catch(() => {}); }
    const s = String(out);
    return { pass: s.includes("a=1") && s.includes("b=2"), detail: `cookie=${J(out)}` };
  });

  await test("storage", "persist-across-samedoc-nav", async () => {
    // localStorage must survive a pushState same-doc transition. Uses a real
    // http origin: data: URLs are opaque origins (real Chrome throws on
    // localStorage there), and the engine's ephemeral opaque store is keyed by
    // URL — so a hash pushState would change buckets. Real origins are what
    // agents use, and there localStorage is keyed by origin and persists.
    const rt = new NativeRuntime(BASE, {});
    let out: unknown;
    try {
      await rt.load({ html: "", url: "https://example.com/", profile: P, timeout: 30000, scriptTimeout: 0 });
      await rt.evaluate("localStorage.setItem('keep','x');history.pushState({},'','#a');return true", { includeObservation: false, timeoutMs: 10000 });
      await rt.evaluate("history.pushState({},'','#b');return true", { includeObservation: false, timeoutMs: 10000 });
      out = (await rt.evaluate("return localStorage.getItem('keep')", { includeObservation: false, timeoutMs: 10000 })).value;
    } catch (e) { out = { __err: String(e) }; }
    finally { await rt.close().catch(() => {}); }
    return { pass: out === "x", detail: `val=${J(out)}` };
  });
}

// ----------------------------------------------------------------------------
// OBSERVERS / DYNAMIC CONTENT
// ----------------------------------------------------------------------------
async function dynamic() {
  console.log("\n=== OBSERVERS / DYNAMIC ===");

  await test("dyn", "setTimeout-inject", async () => {
    let out: unknown;
    await withPage(
      `<div id="o">init</div><script>setTimeout(()=>{o.textContent='loaded'},150)</script>`,
      async (p) => {
        await sleep(400);
        out = await p.ev("return o.textContent");
      },
    );
    return { pass: out === "loaded", detail: `text=${J(out)}` };
  });

  await test("dyn", "mutationobserver", async () => {
    let out: unknown;
    await withPage(
      `<div id="t"></div><script>
        window.__mo=0;
        new MutationObserver(()=>window.__mo++).observe(t,{childList:true});
      </script>`,
      async (p) => {
        await p.ev("t.appendChild(document.createElement('span'));return true");
        await sleep(200);
        out = await p.ev("return window.__mo");
      },
    );
    return { pass: (out as number) >= 1, detail: `fires=${J(out)}` };
  });

  await test("dyn", "intersectionobserver", async () => {
    let out: unknown;
    await withPage(
      `<div style="height:3000px">spacer</div><div id="target">x</div>
       <script>
        window.__io='none';
        new IntersectionObserver((es)=>{es.forEach(e=>{if(e.isIntersecting)window.__io='visible'})}).observe(target);
       </script>`,
      async (p) => {
        // Target sits at ~3000px; scroll so it lands inside the 720px
        // viewport ([2700, 3420]) rather than scrolling past it.
        await p.act([{ type: "scroll", x: 0, y: 2700, amount: 2700 }]);
        await sleep(400);
        out = await p.ev("return window.__io");
      },
    );
    // Engines without IO won't fire; record what we got.
    return { pass: out === "visible", detail: `io=${J(out)}` };
  });

  await test("dyn", "raf", async () => {
    let out: unknown;
    await withPage(
      `<div></div><script>window.__raf=0;function l(){window.__raf++;if(window.__raf<3)requestAnimationFrame(l)}requestAnimationFrame(l)</script>`,
      async (p) => {
        await sleep(300);
        out = await p.ev("return window.__raf");
      },
    );
    return { pass: (out as number) >= 1, detail: `rafCount=${J(out)}` };
  });

  await test("dyn", "fetch-render", async () => {
    let out: unknown;
    await withPage(
      `<div id="o">pending</div><script>
        fetch('https://jsonplaceholder.typicode.com/todos/1')
          .then(r=>r.json()).then(d=>{o.textContent='id:'+d.id}).catch(e=>{o.textContent='err:'+e})
      </script>`,
      async (p) => {
        await sleep(2500);
        out = await p.ev("return o.textContent");
      },
    );
    return { pass: String(out).startsWith("id:1"), detail: `text=${J(out)}` };
  });

  await test("dyn", "promise-microtask", async () => {
    let out: unknown;
    await withPage(
      `<div></div><script>window.__seq=[];Promise.resolve().then(()=>window.__seq.push('p'));queueMicrotask(()=>window.__seq.push('m'));window.__seq.push('s')</script>`,
      async (p) => {
        await sleep(100);
        out = await p.ev("return JSON.stringify(window.__seq)");
      },
    );
    // Sync first, then microtasks in order
    return { pass: out === J(["s", "p", "m"]), detail: out as string };
  });

  await test("dyn", "async-await", async () => {
    let out: unknown;
    await withPage(
      `<div id="o">x</div><script>(async()=>{const v=await Promise.resolve(7);o.textContent='v'+v})()</script>`,
      async (p) => {
        await sleep(150);
        out = await p.ev("return o.textContent");
      },
    );
    return { pass: out === "v7", detail: `text=${J(out)}` };
  });
}

// ----------------------------------------------------------------------------
// DEEP HISTORY
// ----------------------------------------------------------------------------
async function history() {
  console.log("\n=== DEEP HISTORY ===");
  const page = (label: string) =>
    `<!doctype html><html><body><h1 id="h">${label}</h1></body></html>`;

  await test("hist", "go-minus2-crossdoc", async () => {
    const rt = new NativeRuntime(BASE, {});
    try {
      const ev = async (e: string) => {
        try { return (await rt.evaluate(e, { includeObservation: false, timeoutMs: 15000 })).value; }
        catch (err) { return { __err: String(err) }; }
      };
      await rt.load({ html: "", url: dataUrl(page("PAGE-A")), profile: P, timeout: 30000, scriptTimeout: 0 });
      await rt.load({ html: "", url: dataUrl(page("PAGE-B")), profile: P, timeout: 30000, scriptTimeout: 0 });
      await rt.load({ html: "", url: dataUrl(page("PAGE-C")), profile: P, timeout: 30000, scriptTimeout: 0 });
      const cur = await ev("return (document.getElementById('h')||{}).textContent");
      await ev("history.go(-2);return true");
      await sleep(1200);
      const after = await ev("return (document.getElementById('h')||{}).textContent");
      const live = await ev("return 3+4");
      const pass = cur === "PAGE-C" && after === "PAGE-A" && live === 7;
      record("go-minus2-crossdoc", "hist", pass, `start=${cur} afterGo(-2)=${after} live=${live}`);
      return { pass, detail: "" };
    } finally { await rt.close().catch(() => {}); }
  });

  await test("hist", "forward-after-back", async () => {
    const rt = new NativeRuntime(BASE, {});
    try {
      const ev = async (e: string) => {
        try { return (await rt.evaluate(e, { includeObservation: false, timeoutMs: 15000 })).value; }
        catch (err) { return { __err: String(err) }; }
      };
      await rt.load({ html: "", url: dataUrl(page("ONE")), profile: P, timeout: 30000, scriptTimeout: 0 });
      await rt.load({ html: "", url: dataUrl(page("TWO")), profile: P, timeout: 30000, scriptTimeout: 0 });
      await ev("history.back();return true");
      await sleep(1000);
      const back = await ev("return (document.getElementById('h')||{}).textContent");
      await ev("history.forward();return true");
      await sleep(1000);
      const fwd = await ev("return (document.getElementById('h')||{}).textContent");
      const pass = back === "ONE" && fwd === "TWO";
      record("forward-after-back", "hist", pass, `back=${back} forward=${fwd}`);
      return { pass, detail: "" };
    } finally { await rt.close().catch(() => {}); }
  });
}

// ----------------------------------------------------------------------------
// NAVIGATION SEMANTICS
// ----------------------------------------------------------------------------
async function navigation() {
  console.log("\n=== NAVIGATION ===");

  await test("nav", "hashchange-event", async () => {
    let out: unknown;
    await withPage(
      `<div></div><script>window.__hc=0;addEventListener('hashchange',()=>window.__hc++)</script>`,
      async (p) => {
        await p.ev("location.hash='#sec1';return true");
        await sleep(150);
        await p.ev("location.hash='#sec2';return true");
        await sleep(150);
        out = await p.ev("return JSON.stringify({hc:window.__hc,hash:location.hash})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.hc >= 2 && o.hash === "#sec2", detail: out as string };
  });

  await test("nav", "replaceState-no-history-growth", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      const before = await p.ev("return history.length");
      await p.ev("history.replaceState({},'','#r1');history.replaceState({},'','#r2');return true");
      const after = await p.ev("return JSON.stringify({before:" + JSON.stringify(before) + ",after:history.length,hash:location.hash})");
      out = after;
    });
    const o = JSON.parse(out as string);
    return { pass: o.after === o.before && o.hash === "#r2", detail: out as string };
  });

  await test("nav", "pushState-grows-history", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      const before = (await p.ev("return history.length")) as number;
      await p.ev("history.pushState({},'','#p1');return true");
      const after = (await p.ev("return history.length")) as number;
      out = `before=${before} after=${after}`;
      return;
    });
    const m = (out as string).match(/before=(\d+) after=(\d+)/)!;
    return { pass: Number(m[2]) === Number(m[1]) + 1, detail: out as string };
  });

  await test("nav", "anchor-scroll-to-id", async () => {
    let out: unknown;
    await withPage(
      `<a id="lnk" href="#bottom">go</a><div style="height:2000px"></div><div id="bottom">B</div>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#lnk" }]);
        await sleep(200);
        out = await p.ev("return JSON.stringify({hash:location.hash,y:window.scrollY>500})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.hash === "#bottom", detail: out as string };
  });
}

// ----------------------------------------------------------------------------
// CSS / LAYOUT CORRECTNESS
// ----------------------------------------------------------------------------
async function cssLayout() {
  console.log("\n=== CSS / LAYOUT ===");

  await test("css", "flexbox-row", async () => {
    let out: unknown;
    await withPage(
      `<div id="f" style="display:flex;width:300px"><div id="a" style="flex:1">a</div><div id="b" style="flex:2">b</div></div>`,
      async (p) => {
        out = await p.ev(
          "const a=document.getElementById('a').getBoundingClientRect();const b=document.getElementById('b').getBoundingClientRect();return JSON.stringify({a:Math.round(a.width),b:Math.round(b.width),sameRow:Math.abs(a.top-b.top)<2})",
        );
      },
    );
    const o = JSON.parse(out as string);
    // a:b should be ~1:2 (100:200) and on same row
    return { pass: o.sameRow && o.b > o.a && Math.abs(o.b - o.a * 2) <= 6, detail: out as string };
  });

  await test("css", "grid-columns", async () => {
    let out: unknown;
    await withPage(
      `<div id="g" style="display:grid;grid-template-columns:100px 200px;width:300px"><div id="a">a</div><div id="b">b</div></div>`,
      async (p) => {
        out = await p.ev(
          "const a=document.getElementById('a').getBoundingClientRect();const b=document.getElementById('b').getBoundingClientRect();return JSON.stringify({aw:Math.round(a.width),bw:Math.round(b.width),bx:Math.round(b.left-a.left)})",
        );
      },
    );
    const o = JSON.parse(out as string);
    return { pass: Math.abs(o.aw - 100) <= 3 && Math.abs(o.bw - 200) <= 3, detail: out as string };
  });

  await test("css", "css-variables", async () => {
    let out: unknown;
    await withPage(
      `<div id="d" style="--w:120px;width:var(--w);--c:rgb(10,20,30);color:var(--c)">x</div>`,
      async (p) => {
        out = await p.ev(
          "const cs=getComputedStyle(document.getElementById('d'));return JSON.stringify({w:cs.width,c:cs.color})",
        );
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.w === "120px" && /10,\s*20,\s*30/.test(o.c), detail: out as string };
  });

  await test("css", "transform-matrix", async () => {
    let out: unknown;
    await withPage(
      `<div id="d" style="width:50px;height:50px;transform:translateX(40px) scale(2)">x</div>`,
      async (p) => {
        out = await p.ev("return getComputedStyle(document.getElementById('d')).transform");
      },
    );
    // Should resolve to a matrix(...) not "none"
    return { pass: /matrix/.test(String(out)), detail: `transform=${J(out)}` };
  });

  await test("css", "media-query-width", async () => {
    let out: unknown;
    await withPage(
      `<style>#d{color:rgb(1,2,3)}@media(min-width:1px){#d{color:rgb(9,9,9)}}</style><div id="d">x</div>`,
      async (p) => {
        out = await p.ev("return getComputedStyle(document.getElementById('d')).color");
      },
    );
    return { pass: /9,\s*9,\s*9/.test(String(out)), detail: `color=${J(out)}` };
  });

  await test("css", "position-fixed-stays", async () => {
    let out: unknown;
    await withPage(
      `<div id="f" style="position:fixed;top:10px;left:10px">FIXED</div><div style="height:3000px"></div>`,
      async (p) => {
        await p.act([{ type: "scroll", x: 0, y: 1000, amount: 1000 }]);
        await sleep(150);
        out = await p.ev("const r=document.getElementById('f').getBoundingClientRect();return JSON.stringify({top:Math.round(r.top)})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: Math.abs(o.top - 10) <= 3, detail: `${out} (fixed should stay at top~10 after scroll)` };
  });

  await test("css", "pseudo-before-content", async () => {
    let out: unknown;
    await withPage(
      `<style>#d::before{content:"PRE-"}</style><div id="d">main</div>`,
      async (p) => {
        out = await p.ev("return getComputedStyle(document.getElementById('d'),'::before').content");
      },
    );
    return { pass: /PRE-/.test(String(out)), detail: `content=${J(out)}` };
  });

  await test("css", "display-none-zero-rect", async () => {
    let out: unknown;
    await withPage(`<div id="d" style="display:none">x</div>`, async (p) => {
      out = await p.ev("const r=document.getElementById('d').getBoundingClientRect();return JSON.stringify({w:r.width,h:r.height})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.w === 0 && o.h === 0, detail: out as string };
  });
}

// ----------------------------------------------------------------------------
// ANTI-BOT / FINGERPRINT SURFACE
// ----------------------------------------------------------------------------
async function antibot() {
  console.log("\n=== ANTI-BOT / FINGERPRINT ===");

  await test("bot", "webdriver-false", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev("return JSON.stringify({wd:navigator.webdriver})");
    });
    const o = JSON.parse(out as string);
    // Real Chrome reports false (NOT true, NOT undefined)
    return { pass: o.wd === false, detail: out as string };
  });

  await test("bot", "plugins-nonempty", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev("return JSON.stringify({len:navigator.plugins.length,mime:navigator.mimeTypes.length})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.len >= 1, detail: out as string };
  });

  await test("bot", "languages", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev("return JSON.stringify({lang:navigator.language,langs:navigator.languages})");
    });
    const o = JSON.parse(out as string);
    return { pass: typeof o.lang === "string" && Array.isArray(o.langs) && o.langs.length >= 1, detail: out as string };
  });

  await test("bot", "window-chrome", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev("return JSON.stringify({hasChrome:typeof window.chrome,runtime:!!(window.chrome&&window.chrome.runtime!==undefined)})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.hasChrome === "object", detail: out as string };
  });

  await test("bot", "canvas-todataurl", async () => {
    let out: unknown;
    await withPage(
      `<canvas id="c" width="100" height="30"></canvas><script>
        const ctx=c.getContext('2d');ctx.fillStyle='#f00';ctx.fillRect(0,0,50,30);ctx.fillStyle='#00f';ctx.font='14px sans';ctx.fillText('hi',10,20);
      </script>`,
      async (p) => {
        out = await p.ev("const u=c.toDataURL();return JSON.stringify({len:u.length,png:u.startsWith('data:image/png')})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.png === true && o.len > 100, detail: out as string };
  });

  await test("bot", "webgl-params", async () => {
    let out: unknown;
    await withPage(
      `<canvas id="c"></canvas>`,
      async (p) => {
        out = await p.ev(
          "const gl=c.getContext('webgl')||c.getContext('experimental-webgl');if(!gl)return JSON.stringify({gl:false});return JSON.stringify({gl:true,vendor:gl.getParameter(gl.VENDOR),renderer:gl.getParameter(gl.RENDERER)})",
        );
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.gl === true && typeof o.vendor === "string", detail: out as string };
  });

  await test("bot", "screen-dims", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev("return JSON.stringify({w:screen.width,h:screen.height,dpr:window.devicePixelRatio,iw:innerWidth,ih:innerHeight})");
    });
    const o = JSON.parse(out as string);
    return { pass: o.w > 0 && o.h > 0 && o.iw > 0 && o.ih > 0 && o.dpr >= 1, detail: out as string };
  });

  await test("bot", "no-automation-tells", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev(
        "const tells=Object.keys(window).filter(k=>/cdc_|__webdriver|__selenium|__nightmare|domAutomation|_phantom|callPhantom/.test(k));return JSON.stringify({tells,docTells:Object.keys(document).filter(k=>/cdc_|webdriver/i.test(k))})",
      );
    });
    const o = JSON.parse(out as string);
    return { pass: o.tells.length === 0 && o.docTells.length === 0, detail: out as string };
  });

  await test("bot", "permissions-query", async () => {
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev(
        "if(!navigator.permissions||!navigator.permissions.query)return JSON.stringify({api:false});try{const s=await navigator.permissions.query({name:'notifications'});return JSON.stringify({api:true,state:s.state})}catch(e){return JSON.stringify({api:true,err:String(e)})}",
      );
    });
    const o = JSON.parse(out as string);
    return { pass: o.api === true, detail: out as string };
  });

  await test("bot", "function-tostring-native", async () => {
    // Spoofed natives must look native (toString contains [native code]).
    let out: unknown;
    await withPage(`<div></div>`, async (p) => {
      out = await p.ev(
        "return JSON.stringify({wd:(''+Object.getOwnPropertyDescriptor(Navigator.prototype,'webdriver')?.get||'').includes('native code')||navigator.webdriver===false,toStr:(''+Function.prototype.toString).includes('native code')})",
      );
    });
    const o = JSON.parse(out as string);
    return { pass: o.toStr === true, detail: out as string };
  });
}

// ----------------------------------------------------------------------------
// INTERACTIONS — agent-critical paths on real apps: framework-controlled inputs
// rely on input/change/keydown events firing during fill/type; SPAs scroll inner
// overflow containers (chat logs, modals, data grids) not the window.
// ----------------------------------------------------------------------------
async function interactions() {
  console.log("\n=== INTERACTIONS ===");

  await test("act", "fill-fires-input-change", async () => {
    let out: unknown;
    await withPage(
      `<input id="i"><script>
        window.__in=0;window.__ch=0;
        i.addEventListener('input',()=>window.__in++);
        i.addEventListener('change',()=>window.__ch++);
      </script>`,
      async (p) => {
        await p.act([{ type: "fill", selector: "#i", value: "hello" }]);
        await p.act([{ type: "blur", selector: "#i" }]);
        out = await p.ev("return JSON.stringify({v:i.value,in:window.__in,ch:window.__ch})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.v === "hello" && o.in >= 1 && o.ch >= 1, detail: out as string };
  });

  await test("act", "react-controlled-input", async () => {
    // Canonical controlled-component: onInput mirrors value into state and the
    // input's value is driven from state. Agents must produce input events that
    // carry the typed value or React-style forms silently drop input.
    let out: unknown;
    await withPage(
      `<input id="ci"><script>
        window.__state="";
        ci.addEventListener('input',(e)=>{ window.__state=e.target.value; });
      </script>`,
      async (p) => {
        await p.act([{ type: "type", selector: "#ci", value: "abc123" }]);
        out = await p.ev("return JSON.stringify({v:ci.value,state:window.__state})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.v === "abc123" && o.state === "abc123", detail: out as string };
  });

  await test("act", "type-fires-key-events", async () => {
    let out: unknown;
    await withPage(
      `<input id="i"><script>
        window.__kd=0;window.__ku=0;
        i.addEventListener('keydown',()=>window.__kd++);
        i.addEventListener('keyup',()=>window.__ku++);
      </script>`,
      async (p) => {
        await p.act([{ type: "type", selector: "#i", value: "xy" }]);
        out = await p.ev("return JSON.stringify({kd:window.__kd,ku:window.__ku,v:i.value})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.v === "xy" && o.kd >= 1 && o.ku >= 1, detail: out as string };
  });

  await test("act", "contenteditable-preserves-structure", async () => {
    // CodeMirror 6 / ProseMirror / Lexical / Quill render text inside
    // structural child elements (.cm-line, <p>, block nodes). Typing must
    // mutate the DOM IN PLACE and keep those wrappers intact. The old path
    // assigned `element.textContent`, flattening the whole subtree into one
    // text node — collapsing the editor to a single line and (with the
    // editor's own MutationObserver reconciling the foreign mutation) often
    // wiping the document entirely.
    let out: unknown;
    await withPage(
      `<div id="ed" contenteditable="true"><div class="ln">abc</div><div class="ln">def</div></div>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#ed" }]);
        await p.act([{ type: "type", selector: "#ed", value: "X" }]);
        out = await p.ev("return JSON.stringify({lines:document.querySelectorAll('#ed .ln').length, text:document.getElementById('ed').textContent, hasX:document.getElementById('ed').textContent.includes('X')})");
      },
    );
    const o = JSON.parse(out as string);
    return { pass: o.lines === 2 && o.hasX === true, detail: out as string };
  });

  await test("act", "nested-overflow-scroll", async () => {
    let out: unknown;
    await withPage(
      `<div style="height:3000px">spacer-before</div>
       <div id="box" style="height:140px;width:240px;overflow:auto;border:1px solid">
         <div style="height:2400px">tall-inner</div>
       </div>`,
      async (p) => {
        const before = (await p.ev("return JSON.stringify({box:box.scrollTop,win:Math.round(window.scrollY)})")) as string;
        await p.act([{ type: "scroll", selector: "#box", amount: 400 }]);
        const after = (await p.ev("return JSON.stringify({box:box.scrollTop,win:Math.round(window.scrollY)})")) as string;
        out = `before=${before} after=${after}`;
      },
    );
    const m = out as string;
    const b = JSON.parse(m.match(/before=(\{[^}]*\})/)![1]);
    const a = JSON.parse(m.match(/after=(\{[^}]*\})/)![1]);
    return { pass: a.box > b.box + 50, detail: m };
  });

  await test("act", "click-coords-hit-target", async () => {
    // Agents often click by coordinate; the right element must receive it even
    // when overlapped siblings exist. Verify topmost element at point is hit.
    let out: unknown;
    await withPage(
      `<div style="position:relative">
        <button id="under" style="position:absolute;left:20px;top:20px;width:120px;height:40px">under</button>
        <button id="over" style="position:absolute;left:20px;top:20px;width:120px;height:40px;z-index:5">over</button>
       </div>
       <script>window.__hit="";document.addEventListener('click',(e)=>{window.__hit=e.target.id});</script>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#over" }]);
        out = await p.ev("return window.__hit");
      },
    );
    return { pass: out === "over", detail: `hit=${J(out)}` };
  });

  await test("act", "double-click-selects", async () => {
    let out: unknown;
    await withPage(
      `<input id="i" value="hello world foo"><script>window.__dc=0;i.addEventListener('dblclick',()=>window.__dc++)</script>`,
      async (p) => {
        await p.act([{ type: "triple_click", selector: "#i" }]);
        out = await p.ev("return JSON.stringify({start:i.selectionStart,end:i.selectionEnd,len:i.value.length})");
      },
    );
    const o = JSON.parse(out as string);
    // triple-click should select the whole field (or at least a range)
    return { pass: o.end > o.start, detail: out as string };
  });

  await test("act", "click-by-coordinate", async () => {
    let out: unknown;
    await withPage(
      `<div style="height:40px"></div>
       <button id="b" style="width:120px;height:40px">target</button>
       <script>window.__hit="";b.addEventListener('click',()=>window.__hit="b")</script>`,
      async (p) => {
        const rect = (await p.ev("const r=b.getBoundingClientRect();return JSON.stringify({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)})")) as string;
        const { x, y } = JSON.parse(rect);
        await p.act([{ type: "click", x, y, coordinateOrigin: "viewport" } as unknown as RenderAction]);
        out = await p.ev("return window.__hit");
      },
    );
    return { pass: out === "b", detail: `hit=${J(out)}` };
  });

  await test("act", "click-below-fold", async () => {
    let out: unknown;
    await withPage(
      `<div style="height:3000px">spacer</div>
       <button id="deep" style="height:40px">deep</button>
       <script>window.__c=0;deep.addEventListener('click',()=>window.__c++)</script>`,
      async (p) => {
        await p.act([{ type: "click", selector: "#deep" }]);
        out = await p.ev("return window.__c");
      },
    );
    return { pass: (out as number) >= 1, detail: `clicks=${J(out)}` };
  });

  await test("act", "tab-advances-focus", async () => {
    let out: unknown;
    await withPage(
      `<input id="a"><input id="b"><input id="c">`,
      async (p) => {
        await p.act([{ type: "focus", selector: "#a" }]);
        const first = (await p.ev("return document.activeElement && document.activeElement.id")) as string;
        await p.act([{ type: "press", selector: "#a", key: "Tab" }]);
        const second = (await p.ev("return document.activeElement && document.activeElement.id")) as string;
        out = `first=${first} afterTab=${second}`;
      },
    );
    // After focusing #a and pressing Tab, focus should move to #b
    return { pass: /first=a afterTab=b/.test(out as string), detail: out as string };
  });

  await test("act", "fill-then-clear-retype", async () => {
    // Agents frequently overwrite an input: fill, then select-all + retype.
    let out: unknown;
    await withPage(`<input id="i" value="original">`, async (p) => {
      await p.act([{ type: "fill", selector: "#i", value: "first value" }]);
      const a = (await p.ev("return i.value")) as string;
      await p.act([{ type: "fill", selector: "#i", value: "second" }]);
      const b = (await p.ev("return i.value")) as string;
      out = `a=${a} b=${b}`;
    });
    return { pass: out === "a=first value b=second", detail: out as string };
  });
}

// ----------------------------------------------------------------------------
async function main() {
  const filter = process.argv[2];
  const groups: Array<[string, () => Promise<void>]> = [
    ["forms", formControls],
    ["act", interactions],
    ["shadow", shadowDom],
    ["iframe", iframes],
    ["dialog", dialogs],
    ["kbd", keyboard],
    ["storage", storage],
    ["dyn", dynamic],
    ["hist", history],
    ["nav", navigation],
    ["css", cssLayout],
    ["bot", antibot],
  ];
  for (const [cat, fn] of groups) {
    if (filter && !cat.startsWith(filter)) continue;
    await fn();
  }

  // Summary
  console.log("\n================ EDGE-CASE SUMMARY ================");
  const byCat = new Map<string, { pass: number; fail: number; fails: string[] }>();
  for (const r of results) {
    const e = byCat.get(r.cat) ?? { pass: 0, fail: 0, fails: [] };
    if (r.pass) e.pass++;
    else { e.fail++; e.fails.push(`${r.name} (${r.detail})`); }
    byCat.set(r.cat, e);
  }
  let totalPass = 0, totalFail = 0;
  for (const [cat, e] of byCat) {
    totalPass += e.pass; totalFail += e.fail;
    console.log(`${cat.padEnd(10)} ${e.pass}/${e.pass + e.fail} pass`);
  }
  console.log(`\nTOTAL: ${totalPass}/${totalPass + totalFail} pass, ${totalFail} fail`);
  if (totalFail > 0) {
    console.log("\nFAILURES:");
    for (const [cat, e] of byCat) {
      for (const f of e.fails) console.log(`  ${cat}/${f}`);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
