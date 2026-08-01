// IFRAME family: interacting with content inside frames.
//
// Playwright locators do NOT pierce iframes, so in-frame work happens through
// two real browser capabilities that both engines must have:
//   1. coordinate hit-testing that descends into frames — clicking the
//      <iframe> ELEMENT must deliver the click to the frame's content (the
//      child pages render a full-frame button);
//   2. same-origin frame scripting — `eval` actions and assertions reach
//      through `contentDocument` / `window.frames` (and are correctly BLOCKED
//      for opaque-origin sandboxed frames).
// postMessage tasks add a small wait so the async message can arrive.

const P = (file) => ({ local: `iframe/${file}` });

export default [
  // ---------------- click delivery through the frame boundary ----------------
  {
    id: "iframe-click-into-frame",
    category: "iframe",
    source: P("click.html"),
    actions: [
      { do: "click", selector: "#cframe" },
      { do: "wait", ms: 150 },
    ],
    assert: {
      expression: "document.getElementById('pout').textContent",
      equals: "clicked-inside",
    },
  },
  {
    id: "iframe-click-counter-twice",
    category: "iframe",
    source: P("click.html"),
    actions: [
      { do: "click", selector: "#cframe" },
      { do: "click", selector: "#cframe" },
      { do: "wait", ms: 150 },
    ],
    assert: {
      expression: "document.getElementById('pcount').textContent",
      equals: "2",
    },
  },
  {
    // Two nesting levels: the click on the OUTER iframe element must land on
    // the button rendered by the inner-inner document.
    id: "iframe-nested-click-through",
    category: "iframe",
    source: P("nested.html"),
    actions: [
      { do: "click", selector: "#mid" },
      { do: "wait", ms: 150 },
    ],
    assert: {
      expression: "document.getElementById('tout').textContent",
      equals: "deep-clicked",
    },
  },
  {
    id: "iframe-srcdoc-click",
    category: "iframe",
    source: P("srcdoc.html"),
    actions: [
      { do: "click", selector: "#sd" },
      { do: "click", selector: "#sd" },
      { do: "wait", ms: 150 },
    ],
    assert: {
      expression: "document.getElementById('sdcount').textContent",
      equals: "2",
    },
  },
  {
    // Click order across two sibling frames must be preserved (postMessage).
    id: "iframe-two-frames-click-order",
    category: "iframe",
    source: P("two.html"),
    actions: [
      { do: "click", selector: "#fa" },
      { do: "click", selector: "#fb" },
      { do: "wait", ms: 300 },
    ],
    assert: {
      expression: "document.getElementById('plog').textContent",
      equals: "A,B",
    },
  },

  // ---------------- same-origin frame scripting (eval + read-back) ----------------
  {
    id: "iframe-eval-fill-inside",
    category: "iframe",
    source: P("basic.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const d = document.getElementById('frame').contentDocument; const i = d.getElementById('cname'); i.value = 'Frida'; i.dispatchEvent(new Event('input', { bubbles: true })); return i.value; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('frame').contentDocument.getElementById('cecho').textContent",
      equals: "Frida",
    },
  },
  {
    id: "iframe-eval-submit-inside",
    category: "iframe",
    source: P("basic.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const d = document.getElementById('frame').contentDocument; const i = d.getElementById('cname'); i.value = 'Linus'; i.dispatchEvent(new Event('input', { bubbles: true })); d.getElementById('csubmit').click(); return 1; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('frame').contentDocument.getElementById('cresult').textContent",
      equals: "submitted:Linus",
    },
  },
  {
    // The parent page itself pulls the value back out of the frame.
    id: "iframe-parent-reads-frame-value",
    category: "iframe",
    source: P("basic.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const d = document.getElementById('frame').contentDocument; const i = d.getElementById('cname'); i.value = 'Ada'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()",
      },
      { do: "click", selector: "#read-btn" },
    ],
    assert: {
      expression: "document.getElementById('pecho').textContent",
      equals: "frame-said:Ada",
    },
  },
  {
    // Swap the frame's src from the parent, then read the NEW document.
    id: "iframe-swap-src-and-read",
    category: "iframe",
    source: P("basic.html"),
    actions: [
      { do: "click", selector: "#swap-btn" },
      { do: "wait", ms: 700 },
    ],
    assert: {
      expression:
        "document.getElementById('frame').contentDocument.getElementById('marker').textContent",
      equals: "child-two",
    },
  },
  {
    id: "iframe-nested-eval-drill",
    category: "iframe",
    source: P("nested.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const inner = document.getElementById('mid').contentDocument.getElementById('inner').contentDocument; const i = inner.getElementById('dinput'); i.value = 'deep-val'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('mid').contentDocument.getElementById('inner').contentDocument.getElementById('decho').textContent",
      equals: "deep:deep-val",
    },
  },
  {
    id: "iframe-srcdoc-eval-read",
    category: "iframe",
    source: P("srcdoc.html"),
    actions: [{ do: "wait", ms: 300 }],
    assert: {
      expression:
        "document.getElementById('sd').contentDocument.getElementById('sdmark').textContent",
      equals: "srcdoc-alive",
    },
  },

  // ---------------- opaque-origin (sandboxed) frames ----------------
  {
    // Parent can't see in, but the click must still land and postMessage back.
    id: "iframe-sandbox-click-postmessage",
    category: "iframe",
    source: P("sandbox.html"),
    actions: [
      { do: "click", selector: "#sframe" },
      { do: "wait", ms: 300 },
    ],
    assert: {
      expression: "document.getElementById('sout').textContent",
      equals: "sandbox-clicked:1",
    },
  },
  {
    // Security fidelity: contentDocument of an opaque-origin frame is null.
    id: "iframe-sandbox-origin-isolation",
    category: "iframe",
    source: P("sandbox.html"),
    actions: [{ do: "wait", ms: 300 }],
    assert: {
      expression:
        "(() => { const f = document.getElementById('sframe'); try { return f.contentDocument ? 'accessible' : 'null-doc'; } catch (e) { return 'blocked'; } })()",
      equals: "null-doc",
    },
  },

  // ---------------- stable real site ----------------
  {
    // Classic frameset page: drill window.frames two levels deep.
    id: "iframe-real-nested-frames",
    category: "iframe",
    source: { url: "https://the-internet.herokuapp.com/nested_frames" },
    actions: [{ do: "wait", ms: 700 }],
    assert: {
      expression:
        "(() => { try { return frames['frame-top'].frames['frame-middle'].document.body.textContent.trim(); } catch (e) { return 'err:' + String(e).slice(0, 40); } })()",
      equals: "MIDDLE",
    },
  },
];
