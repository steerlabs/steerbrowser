// Drives the native server through every section of fixture.html and reports
// per-probe pass/fail with evidence. Designed to surface what works vs. what's
// degraded vs. broken from an agent's perspective.
//
// Usage:
//   FIXTURE=http://127.0.0.1:NNN STEER=http://127.0.0.1:8820 node tools/edge-case-probes/probe.mjs

const FIXTURE = process.env.FIXTURE ?? "http://127.0.0.1:51478";
const STEER = process.env.STEER ?? "http://127.0.0.1:8820";

let nextId = 1;
async function sabp(method, params) {
  const res = await fetch(`${STEER}/sabp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

const results = [];
function record(name, status, evidence) {
  // Stringify objects, especially error envelopes from runtime.evaluate
  const ev = typeof evidence === "string" ? evidence
    : evidence instanceof Error ? `error:${evidence.message}`
    : JSON.stringify(evidence);
  results.push({ name, status, evidence: ev });
  const tag = status === "PASS" ? "✓" : status === "DEGRADED" ? "~" : status === "FAIL" ? "✗" : "·";
  console.log(`${tag} ${name} :: ${ev?.slice(0, 200)}`);
}

const evalRaw = async (sid, expression) => {
  const r = await sabp("runtime.evaluate", { sessionId: sid, expression });
  return r.value;
};
const evalReturn = (sid, expr) => evalRaw(sid, `return (${expr});`);
const evalBlock = (sid, body) => evalRaw(sid, body);

// Returns true if v is the engine's evaluation-error envelope
const isErr = (v) => v && typeof v === "object" && typeof v.error === "string";
// Returns the evidence string for an evaluation result
const evidenceOf = (v) => isErr(v) ? `eval-error:${v.error.split("\n")[0].slice(0, 140)}` : JSON.stringify(v);

const click = (sid, selector) => sabp("page.act", {
  sessionId: sid,
  action: { type: "click", target: { kind: "css", value: selector } },
  includeObservation: false,
});
const fill = (sid, selector, value) => sabp("page.act", {
  sessionId: sid,
  action: { type: "fill", target: { kind: "css", value: selector }, value },
  includeObservation: false,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probeAtUrl(url, fn) {
  const sess = await sabp("session.create", { url });
  const sid = sess.sessionId;
  try {
    await fn(sid);
  } finally {
    await sabp("session.close", { sessionId: sid });
  }
}

async function main() {
  // ---------- BLOCK 1: Clicks (one fresh session per cluster, so a navigation can't poison later probes) ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#btn-plain");
    let v = await evalReturn(sid, `document.querySelector('#click-target').textContent`);
    record("click: plain button + handler fires", v === "clicked-plain" ? "PASS" : "FAIL", evidenceOf(v));

    v = await evalReturn(sid, `document.querySelector('#click-counter').textContent`);
    record("click: handler counter increments", v === "1" ? "PASS" : "FAIL", evidenceOf(v));

    await click(sid, "#btn-disabled");
    v = await evalReturn(sid, `document.querySelector('#click-target').textContent`);
    record(
      "click: disabled button is no-op (real browser blocks)",
      v === "clicked-plain" ? "PASS" : "FAIL",
      `target=${v}`,
    );
  });

  // Anchor clicks - separate session because they may navigate the document
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#link-href");
    let v = await evalReturn(sid, `[location.hash, document.querySelector('h1#page-title')?.textContent]`);
    record(
      "click: anchor href=#fragment updates location.hash",
      Array.isArray(v) && v[0] === "#hash-target" ? "PASS" : "FAIL",
      evidenceOf(v),
    );
  });

  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#link-js");
    let v = await evalReturn(sid, `document.querySelector('#js-href-target')?.textContent`);
    record(
      "click: javascript: href executes inline (does NOT navigate)",
      v === "js href fired" ? "PASS" : "FAIL",
      evidenceOf(v),
    );
  });

  // target=_blank
  await probeAtUrl(FIXTURE, async (sid) => {
    const before = await evalReturn(sid, `location.href`);
    await click(sid, "#link-blank");
    await sleep(50);
    const after = await evalReturn(sid, `location.href`);
    record(
      "click: target=_blank does NOT replace current document",
      before === after ? "PASS" : "FAIL",
      `before=${before} after=${after}`,
    );
  });

  // ---------- BLOCK 2: Forms ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await fill(sid, "#in-text", "hello");
    let v = await evalReturn(sid, `document.querySelector('#in-text').value`);
    record("form: text fill", v === "hello" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-email", "agent@example.com");
    v = await evalReturn(sid, `document.querySelector('#in-email').value`);
    record("form: email fill", v === "agent@example.com" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-password", "secret123");
    v = await evalReturn(sid, `document.querySelector('#in-password').value`);
    record("form: password fill", v === "secret123" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-number", "42");
    v = await evalReturn(sid, `document.querySelector('#in-number').valueAsNumber`);
    record("form: number .valueAsNumber", v === 42 ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-range", "75");
    v = await evalReturn(sid, `document.querySelector('#in-range').value`);
    record("form: range fill", v === "75" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-date", "2024-06-01");
    v = await evalReturn(sid, `document.querySelector('#in-date').value`);
    record("form: date fill", v === "2024-06-01" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-time", "14:30");
    v = await evalReturn(sid, `document.querySelector('#in-time').value`);
    record("form: time fill", v === "14:30" ? "PASS" : "FAIL", evidenceOf(v));

    await fill(sid, "#in-color", "#00ff00");
    v = await evalReturn(sid, `document.querySelector('#in-color').value`);
    record("form: color fill", v === "#00ff00" ? "PASS" : "FAIL", evidenceOf(v));

    await click(sid, "#in-checkbox");
    v = await evalReturn(sid, `document.querySelector('#in-checkbox').checked`);
    record("form: checkbox click toggles", v === true ? "PASS" : "FAIL", evidenceOf(v));

    await click(sid, "#in-radio-b");
    v = await evalReturn(
      sid,
      `[document.querySelector('#in-radio-a').checked, document.querySelector('#in-radio-b').checked]`,
    );
    record(
      "form: radio click — exclusive within name group",
      Array.isArray(v) && JSON.stringify(v) === "[false,true]" ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await fill(sid, "#in-textarea", "multi\nline");
    v = await evalReturn(sid, `document.querySelector('#in-textarea').value`);
    record("form: textarea fill (multi-line)", v === "multi\nline" ? "PASS" : "FAIL", evidenceOf(v));

    await sabp("page.act", {
      sessionId: sid,
      action: { type: "select", target: { kind: "css", value: "#in-select" }, value: "b" },
      includeObservation: false,
    });
    v = await evalReturn(sid, `document.querySelector('#in-select').value`);
    record("form: <select> via page.act type=select", v === "b" ? "PASS" : "FAIL", evidenceOf(v));

    v = await evalBlock(
      sid,
      `
      const s = document.querySelector('#in-multiselect');
      s.options[0].selected = true;
      s.options[2].selected = true;
      return Array.from(s.selectedOptions).map(o=>o.value);
      `,
    );
    record(
      "form: multi-select programmatic selection",
      Array.isArray(v) && JSON.stringify(v) === '["x","z"]' ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    // DataTransfer-based file population
    v = await evalBlock(
      sid,
      `
      const inp = document.querySelector('#in-file');
      const f = new File(['hello'], 'test.txt', { type: 'text/plain' });
      const dt = new DataTransfer();
      dt.items.add(f);
      inp.files = dt.files;
      return [inp.files.length, inp.files[0]?.name, inp.files[0]?.size];
      `,
    );
    record(
      "form: file input via new DataTransfer() + items.add()",
      Array.isArray(v) && v[0] === 1 ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    // SABP-native upload action
    const upRes = await sabp("page.act", {
      sessionId: sid,
      action: {
        type: "upload",
        target: { kind: "css", value: "#in-multifile" },
        files: [
          { name: "a.txt", content: "aGVsbG8=", mimeType: "text/plain" }, // "hello" base64
          { name: "b.txt", content: "Ynll", mimeType: "text/plain" },     // "bye"
        ],
      },
      includeObservation: false,
    });
    v = await evalReturn(
      sid,
      `(() => { const f = document.querySelector('#in-multifile').files; return [f.length, f[0]?.name, f[1]?.name]; })()`,
    );
    record(
      "form: SABP upload action populates File list",
      Array.isArray(v) && v[0] === 2 ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    v = await evalReturn(
      sid,
      `(() => {
        const f = document.querySelector('#form-validate');
        const t = document.querySelector('#in-text');
        return [f.checkValidity(), t.validity.valid];
      })()`,
    );
    record(
      "form: HTML5 .checkValidity() / .validity API",
      Array.isArray(v) && typeof v[0] === "boolean" ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#form-submit");
    await sleep(80);
    v = await evalReturn(sid, `document.querySelector('#form-result')?.textContent`);
    record(
      "form: submit + FormData serialization",
      typeof v === "string" && v.includes("text=hello") && v.includes("email=agent@example.com")
        ? "PASS"
        : "FAIL",
      typeof v === "string" ? v.slice(0, 120) : evidenceOf(v),
    );
  });

  // ---------- BLOCK 3: Scroll ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalBlock(sid, `window.scrollTo(0, 800); return window.scrollY;`);
    record("scroll: window.scrollTo", typeof v === "number" && v > 0 ? "PASS" : "FAIL", evidenceOf(v));

    v = await evalReturn(sid, `document.querySelector('#scroll-pos').textContent`);
    record(
      "scroll: scroll event listener fires",
      typeof v === "string" && v !== "scrollY=0" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const s = document.querySelector('#scroller-overflow');
      s.scrollTop = 200;
      return [s.scrollTop, s.dataset.scrollTop ?? null];
      `,
    );
    record(
      "scroll: overflow div scrollTop assignment",
      Array.isArray(v) && v[0] === 200 ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      document.querySelector('#kbd-input').scrollIntoView({ block: 'start' });
      return document.querySelector('#kbd-input').getBoundingClientRect().top;
      `,
    );
    record(
      "scroll: scrollIntoView positions element",
      typeof v === "number" ? "PASS" : "FAIL",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 4: Layout ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalReturn(
      sid,
      `(() => {
        const cs = getComputedStyle(document.querySelector('.grid'));
        return [cs.display, cs.gridTemplateColumns];
      })()`,
    );
    record(
      "layout: CSS Grid computed style",
      Array.isArray(v) && v[0] === "grid" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalReturn(sid, `getComputedStyle(document.querySelector('.flex')).display`);
    record("layout: flex display", v === "flex" ? "PASS" : "DEGRADED", evidenceOf(v));

    v = await evalBlock(
      sid,
      `
      // Real browsers require elementFromPoint coordinates to be within
      // the viewport — coords outside return null. The fixture's stack
      // section sits below the initial viewport, so we scroll it into
      // view first, then sample at the now-visible (top, left) of the
      // top-z-index box. This is the same setup an agent would use
      // before a coordinate click.
      const front = document.querySelector('#front-box');
      front.scrollIntoView({ block: 'center' });
      const r = front.getBoundingClientRect();
      const pt = document.elementFromPoint(r.left + 5, r.top + 5);
      return pt?.id ?? pt?.tagName ?? null;
      `,
    );
    record(
      "layout: elementFromPoint hits topmost z-index",
      v === "front-box" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalReturn(
      sid,
      `(() => {
        return [
          getComputedStyle(document.querySelector('#hidden-el')).display,
          getComputedStyle(document.querySelector('#invisible-el')).visibility,
        ];
      })()`,
    );
    record(
      "layout: display:none + visibility:hidden",
      Array.isArray(v) && v[0] === "none" && v[1] === "hidden" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const b = document.querySelector('#anim-btn');
      b.classList.add('active');
      const cs = getComputedStyle(b);
      return [cs.transform, cs.transitionDuration];
      `,
    );
    record(
      "layout: CSS transition declarative",
      Array.isArray(v) && v[1].endsWith("s") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 5: Dynamic ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#add-row");
    await click(sid, "#add-row");
    await click(sid, "#add-row");
    await sleep(60);
    let v = await evalReturn(
      sid,
      `[document.querySelectorAll('#rows li').length, document.querySelector('#mut-count').textContent]`,
    );
    record(
      "dynamic: appendChild + MutationObserver",
      Array.isArray(v) && v[0] === 3 ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      document.querySelector('#lazy-host').scrollTop = 600;
      return new Promise(r => setTimeout(() => r(document.querySelector('#int-count').textContent), 150));
      `,
    );
    record(
      "dynamic: IntersectionObserver fires on scroll",
      typeof v === "string" && v.startsWith("intersections=") && Number(v.split("=")[1]) > 0 ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 6: Iframes ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalBlock(
      sid,
      `
      const f = document.querySelector('#srcdoc-frame');
      return [!!f, !!f.contentDocument, f.contentDocument?.querySelector('#inside')?.textContent ?? null];
      `,
    );
    record(
      "iframe: srcdoc → contentDocument query",
      Array.isArray(v) && v[1] === true && v[2] === "in-frame" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const f = document.querySelector('#srcdoc-frame');
      f.contentDocument.querySelector('#inside').click();
      return f.contentDocument.body.dataset.clicked ?? null;
      `,
    );
    record(
      "iframe: programmatic click inside srcdoc fires onclick",
      v === "yes" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const f = document.querySelector('#srcdoc-frame');
      const r = f.getBoundingClientRect();
      return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
      `,
    );
    if (Array.isArray(v) && v[0] > 0) {
      // reset and try a coordinate-based click
      await evalBlock(sid, `document.querySelector('#srcdoc-frame').contentDocument.body.dataset.clickedByCoord = '';`);
      await sabp("page.act", {
        sessionId: sid,
        action: { type: "click", x: v[0], y: v[1] },
        includeObservation: false,
      });
      const after = await evalReturn(
        sid,
        `document.querySelector('#srcdoc-frame').contentDocument.body.dataset.clickedByCoord`,
      );
      record(
        "iframe: coordinate click recurses into iframe layout",
        after === "yes" ? "PASS" : "DEGRADED",
        evidenceOf(after),
      );
    }

    v = await evalBlock(
      sid,
      `
      const f = document.querySelector('#data-frame');
      return [!!f.contentDocument, f.contentDocument?.querySelector('#data-marker')?.textContent ?? null];
      `,
    );
    record(
      "iframe: data: URL contentDocument",
      Array.isArray(v) && v[1] === "data-iframe" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 7: Shadow DOM + Custom Elements ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalReturn(sid, `document.querySelector('#greet').textContent`);
    record(
      "custom-element: connectedCallback",
      v === "Hello World" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const g = document.querySelector('#greet');
      g.setAttribute('name', 'Steer');
      return g.textContent;
      `,
    );
    record(
      "custom-element: attributeChangedCallback",
      v === "Hello Steer" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const c = document.querySelector('#counter');
      const root = c.shadowRoot;
      root.querySelector('#shadow-btn').click();
      root.querySelector('#shadow-btn').click();
      return root.querySelector('#shadow-btn').textContent;
      `,
    );
    record(
      "shadow-DOM: open shadow root + click handler inside",
      v === "2" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalReturn(sid, `document.querySelector('#closed').shadowRoot`);
    record(
      "shadow-DOM: closed shadow root inaccessible from outside",
      v === null ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalReturn(
      sid,
      `document.querySelector('#slot-host').shadowRoot.querySelector('header').textContent`,
    );
    record("shadow-DOM: slot rendering", typeof v === "string" ? "PASS" : "DEGRADED", evidenceOf(v));

    v = await evalReturn(sid, `document.querySelector('#lifecycle-trace').textContent`);
    record(
      "custom-element: lifecycle trace recorded",
      typeof v === "string" && v.includes("connected:greet") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 8: Canvas / WebGL ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalReturn(sid, `document.querySelector('#canvas-2d-pixel').textContent`);
    record(
      "canvas: 2D fillRect + getImageData round-trip",
      typeof v === "string" && v.startsWith("rgba(") && v !== "rgba(0,0,0,0)" ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    v = await evalReturn(sid, `document.querySelector('#canvas-gl-status').textContent`);
    record(
      "canvas: WebGL clear + readPixels",
      typeof v === "string" && v.startsWith("gl-pixel=") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 9: Media ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalReturn(sid, `document.querySelector('#media-status').textContent`);
    record(
      "media: <audio>/<video> readyState API",
      typeof v === "string" && v.includes("readyState") ? "PASS" : "FAIL",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 10: Navigation ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#push-state");
    let v = await evalReturn(sid, `[location.hash, document.querySelector('#nav-hash').textContent]`);
    record(
      "nav: history.pushState updates location.hash",
      Array.isArray(v) && v[0] === "#one" ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#hashchange-trigger");
    await sleep(40);
    v = await evalReturn(sid, `document.querySelector('#nav-hash').textContent`);
    record(
      "nav: location.hash mutation fires hashchange listener",
      v === "#three" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 11: Storage ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#ls-set");
    let v = await evalReturn(sid, `document.querySelector('#ls-out').textContent`);
    record(
      "storage: localStorage set+get",
      typeof v === "string" && v.startsWith("v-") ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#ss-set");
    v = await evalReturn(sid, `document.querySelector('#ss-out').textContent`);
    record(
      "storage: sessionStorage set+get",
      typeof v === "string" && v.startsWith("sv-") ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#ck-set");
    v = await evalReturn(sid, `document.querySelector('#ck-out').textContent`);
    record(
      "storage: document.cookie set+read",
      typeof v === "string" && v.includes("ck=") ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#idb-set");
    await sleep(300);
    v = await evalReturn(sid, `document.querySelector('#idb-out').textContent`);
    record(
      "storage: IndexedDB open + put + get",
      typeof v === "string" && v.includes('"v":') ? "PASS"
      : v === "idb-error" ? "FAIL"
      : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 12: Network ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#fetch-btn");
    await sleep(100);
    let v = await evalReturn(sid, `document.querySelector('#fetch-out').textContent`);
    record(
      "net: fetch GET",
      typeof v === "string" && v.startsWith("fetch:echo(") ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#xhr-btn");
    await sleep(100);
    v = await evalReturn(sid, `document.querySelector('#xhr-out').textContent`);
    record(
      "net: XMLHttpRequest GET",
      typeof v === "string" && v.startsWith("xhr:echo(") ? "PASS" : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#ws-btn");
    await sleep(500);
    v = await evalReturn(sid, `document.querySelector('#ws-out').textContent`);
    record(
      "net: WebSocket open + send + recv",
      typeof v === "string" && v.startsWith("ws:msg=") ? "PASS"
      : typeof v === "string" && v.startsWith("ws:") ? "DEGRADED"
      : "FAIL",
      evidenceOf(v),
    );

    await click(sid, "#sse-btn");
    await sleep(600);
    v = await evalReturn(sid, `document.querySelector('#sse-out').textContent`);
    record(
      "net: EventSource (Server-Sent Events)",
      typeof v === "string" && v.startsWith("sse:hello") ? "PASS"
      : typeof v === "string" && v.startsWith("sse:") ? "DEGRADED"
      : "FAIL",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 13: Feature detection ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#feat-run");
    await sleep(40);
    const v = await evalReturn(sid, `document.querySelector('#feat-out').textContent`);
    console.log("\n--- Feature detection report ---\n" + (typeof v === "string" ? v : evidenceOf(v)) + "\n");
    results.push({ name: "feature-probe-summary", status: "INFO", evidence: typeof v === "string" ? v : evidenceOf(v) });
  });

  // ---------- BLOCK 14: Drag & drop ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    const v = await evalBlock(
      sid,
      `
      const src = document.querySelector('#drag-src');
      const zone = document.querySelector('#drop-zone');
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dt.setData('text/plain', 'payload');
      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return document.querySelector('#dnd-state').textContent;
      `,
    );
    record(
      "dnd: synthetic dragstart/dragover/drop",
      typeof v === "string" && v.startsWith("drop:") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 15: Keyboard ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await sabp("page.act", {
      sessionId: sid,
      action: { type: "focus", target: { kind: "css", value: "#kbd-input" } },
      includeObservation: false,
    });
    await sabp("page.act", {
      sessionId: sid,
      action: { type: "type", target: { kind: "css", value: "#kbd-input" }, value: "ab" },
      includeObservation: false,
    });
    let v = await evalReturn(sid, `document.querySelector('#kbd-trace').textContent`);
    record(
      "kbd: type fires keydown/keypress/keyup",
      typeof v === "string" && v.includes("keydown:") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    await sabp("page.act", {
      sessionId: sid,
      action: { type: "press", target: { kind: "css", value: "#kbd-input" }, key: "Enter" },
      includeObservation: false,
    });
    v = await evalReturn(sid, `document.querySelector('#kbd-trace').textContent`);
    record(
      "kbd: press Enter fires key events",
      typeof v === "string" && v.includes("Enter") ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 16: Focus ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    const v = await evalBlock(
      sid,
      `
      document.querySelector('#focus-b').focus();
      return [document.activeElement?.id ?? null, document.querySelector('#focus-state').textContent];
      `,
    );
    record(
      "focus: element.focus() + activeElement",
      Array.isArray(v) && v[0] === "focus-b" ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 17: Workers ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    await click(sid, "#worker-btn");
    await sleep(300);
    const v = await evalReturn(sid, `document.querySelector('#worker-out').textContent`);
    record(
      "workers: Web Worker postMessage round-trip",
      v === "worker:42" ? "PASS"
      : typeof v === "string" && v.startsWith("worker:") ? "DEGRADED"
      : "FAIL",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 18: CSS modern ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    let v = await evalBlock(
      sid,
      `
      const cs = getComputedStyle(document.querySelector('.cq-target'));
      return [cs.color, cs.fontWeight];
      `,
    );
    record(
      "css: @container query resolution",
      Array.isArray(v) ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );

    v = await evalBlock(
      sid,
      `
      const d = document.querySelector('#details-el');
      d.open = true;
      return d.open;
      `,
    );
    record("css: <details> open", v === true ? "PASS" : "DEGRADED", evidenceOf(v));

    v = await evalBlock(
      sid,
      `
      const d = document.querySelector('#dialog-el');
      let err = null;
      try { d.showModal(); } catch (e) { err = e.message; }
      return [d.open, err];
      `,
    );
    record(
      "css: <dialog>.showModal()",
      Array.isArray(v) && v[0] === true ? "PASS" : "DEGRADED",
      evidenceOf(v),
    );
  });

  // ---------- BLOCK 19: Screenshot + computer-use ----------
  await probeAtUrl(FIXTURE, async (sid) => {
    const snap = await sabp("computer.screenshot", { sessionId: sid });
    record(
      "screenshot: computer.screenshot returns PNG bytes",
      snap?.data && snap.data.length > 100 ? "PASS" : "DEGRADED",
      `width=${snap?.width} height=${snap?.height} bytes=${snap?.data?.length}`,
    );

    let v = await evalBlock(
      sid,
      `
      document.querySelector('#click-target').textContent = 'reset';
      const r = document.querySelector('#btn-plain').getBoundingClientRect();
      return [Math.round(r.left + r.width/2), Math.round(r.top + r.height/2)];
      `,
    );
    if (Array.isArray(v)) {
      await sabp("computer.act", {
        sessionId: sid,
        action: { type: "click", x: v[0], y: v[1] },
      });
      const after = await evalReturn(sid, `document.querySelector('#click-target').textContent`);
      record(
        "computer-use: coordinate click hits button at its rect",
        after === "clicked-plain" ? "PASS" : "FAIL",
        evidenceOf(after),
      );
    }
  });

  // ---------- SUMMARY ----------
  const groups = { PASS: 0, DEGRADED: 0, FAIL: 0, INFO: 0 };
  for (const r of results) groups[r.status] = (groups[r.status] || 0) + 1;
  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify(groups));
  console.log("\n=== DEGRADED + FAILED ===");
  for (const r of results) {
    if (r.status === "DEGRADED" || r.status === "FAIL") {
      console.log(`[${r.status}] ${r.name}\n   ${r.evidence}`);
    }
  }
}

main().catch((e) => {
  console.error("PROBE-FATAL:", e);
  process.exit(1);
});
