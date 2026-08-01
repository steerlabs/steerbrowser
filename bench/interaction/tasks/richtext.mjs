// RICHTEXT family: contenteditable editors.
//
// Covers sequential typing, Enter block-splitting, keyboard chords
// (Ctrl/Cmd+A/B/I — the pages accept EITHER modifier and run execCommand, so
// the chord is platform-neutral), caret placement via Range/Selection,
// toolbar buttons that must not steal the selection (mousedown
// preventDefault), and contenteditable="plaintext-only".
// Assertions check the produced markup (b/i/h2/a) or text, never the input.

const P = (file) => ({ local: `richtext/${file}` });

export default [
  // ---------------- basic typing ----------------
  {
    id: "richtext-type-basic",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "Hello world" },
    ],
    assert: {
      expression:
        "document.getElementById('editor').textContent + '|' + document.getElementById('echo').textContent",
      equals: "Hello world|Hello world",
    },
  },
  {
    id: "richtext-fill-contenteditable",
    category: "richtext",
    source: P("editor.html"),
    actions: [{ do: "fill", selector: "#editor", value: "quick brown fox" }],
    assert: {
      expression:
        "document.getElementById('editor').textContent + '|' + document.getElementById('echo').textContent",
      equals: "quick brown fox|quick brown fox",
    },
  },
  {
    // Enter inside contenteditable must split into a new block element.
    id: "richtext-enter-creates-block",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "first" },
      { do: "press", selector: "#editor", key: "Enter" },
      { do: "type", selector: "#editor", value: "second" },
    ],
    assert: {
      expression:
        "(() => { const ed = document.getElementById('editor'); return ed.textContent.replace(/\\n/g, '') + '|' + (ed.querySelectorAll('div,p,br').length >= 1); })()",
      equals: "firstsecond|true",
    },
  },
  {
    // Per-keystroke input events (4 chars -> 4 events).
    id: "richtext-input-event-count",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "abcd" },
    ],
    assert: {
      expression: "document.getElementById('ev-count').textContent",
      equals: "4",
    },
  },
  {
    id: "richtext-type-then-backspace-empty",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "x" },
      { do: "press", selector: "#editor", key: "Backspace" },
    ],
    assert: {
      expression:
        "document.getElementById('editor').textContent + '|' + document.getElementById('status').textContent",
      equals: "|empty",
    },
  },

  // ---------------- keyboard formatting chords ----------------
  {
    id: "richtext-select-all-bold-keyboard",
    category: "richtext",
    source: P("caret.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "press", selector: "#editor", key: "Control+b" },
    ],
    assert: {
      expression:
        "(document.querySelector('#editor b, #editor strong') || { textContent: 'none' }).textContent",
      equals: "HelloWorld",
    },
  },
  {
    id: "richtext-select-all-italic-keyboard",
    category: "richtext",
    source: P("caret.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "press", selector: "#editor", key: "Control+i" },
    ],
    assert: {
      expression:
        "(document.querySelector('#editor i, #editor em') || { textContent: 'none' }).textContent",
      equals: "HelloWorld",
    },
  },
  {
    // Toggle bold ON mid-typing, then OFF: only the middle run is bold.
    id: "richtext-bold-toggle-typing",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "plain " },
      { do: "press", selector: "#editor", key: "Control+b" },
      { do: "type", selector: "#editor", value: "bold" },
      { do: "press", selector: "#editor", key: "Control+b" },
      { do: "type", selector: "#editor", value: " after" },
    ],
    assert: {
      // Chrome renders the momentarily-trailing typed space as U+00A0 —
      // normalize before comparing.
      expression:
        "(() => { const norm = (s) => s.replace(/\\u00a0/g, ' '); const b = document.querySelector('#editor b, #editor strong'); return norm(b ? b.textContent : 'none') + '|' + norm(document.getElementById('editor').textContent); })()",
      equals: "bold|plain bold after",
    },
  },
  {
    id: "richtext-select-all-delete",
    category: "richtext",
    source: P("caret.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "press", selector: "#editor", key: "Backspace" },
    ],
    assert: {
      expression: "document.getElementById('editor').textContent",
      equals: "",
    },
  },

  // ---------------- caret placement via Range/Selection ----------------
  {
    // Place the caret INSIDE the word ("Hello|World") and type — insertion
    // must happen at the caret, not at the click point or end.
    id: "richtext-insert-at-caret-middle",
    category: "richtext",
    source: P("caret.html"),
    actions: [
      { do: "click", selector: "#editor" },
      {
        do: "eval",
        expression:
          "(() => { const ed = document.getElementById('editor'); ed.focus(); const r = document.createRange(); r.setStart(ed.firstChild, 5); r.collapse(true); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()",
      },
      { do: "type", selector: "#editor", value: " brave " },
    ],
    assert: {
      expression: "document.getElementById('editor').textContent",
      equals: "Hello brave World",
    },
  },
  {
    id: "richtext-append-at-end",
    category: "richtext",
    source: P("caret.html"),
    actions: [
      { do: "click", selector: "#editor" },
      {
        do: "eval",
        expression:
          "(() => { const ed = document.getElementById('editor'); ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()",
      },
      { do: "type", selector: "#editor", value: "!!!" },
    ],
    assert: {
      expression: "document.getElementById('editor').textContent",
      equals: "HelloWorld!!!",
    },
  },
  {
    // Append inside the SECOND paragraph without disturbing block structure.
    id: "richtext-multi-paragraph-append",
    category: "richtext",
    source: P("paragraphs.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const ed = document.getElementById('editor'); ed.focus(); const p2 = document.getElementById('p2'); const r = document.createRange(); r.selectNodeContents(p2); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()",
      },
      { do: "type", selector: "#editor", value: " gamma" },
    ],
    assert: {
      expression:
        "document.getElementById('p2').textContent + '|' + document.getElementById('block-count').textContent",
      equals: "beta paragraph gamma|2",
    },
  },

  // ---------------- toolbar formatting ----------------
  {
    // The toolbar button preventDefaults mousedown so the editor selection
    // must survive the click and get bolded.
    id: "richtext-toolbar-bold-button",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "format me" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "click", selector: "#btn-bold" },
    ],
    assert: {
      expression:
        "(document.querySelector('#editor b, #editor strong') || { textContent: 'none' }).textContent",
      equals: "format me",
    },
  },
  {
    id: "richtext-toolbar-format-h2",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "Heading text" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "click", selector: "#btn-h2" },
    ],
    assert: {
      expression:
        "(document.querySelector('#editor h2') || { textContent: 'none' }).textContent",
      equals: "Heading text",
    },
  },
  {
    id: "richtext-toolbar-create-link",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "steer docs" },
      { do: "press", selector: "#editor", key: "Control+a" },
      { do: "click", selector: "#btn-link" },
    ],
    assert: {
      expression:
        "(() => { const a = document.querySelector('#editor a'); return a ? a.getAttribute('href') + '|' + a.textContent : 'none'; })()",
      equals: "https://steer.example/doc|steer docs",
    },
  },

  // ---------------- plaintext-only ----------------
  {
    id: "richtext-plaintext-only-type",
    category: "richtext",
    source: P("editor.html"),
    actions: [
      { do: "click", selector: "#plain" },
      { do: "type", selector: "#plain", value: "no formatting" },
    ],
    assert: {
      expression:
        "document.getElementById('plain').textContent + '|' + document.getElementById('plain-echo').textContent",
      equals: "no formatting|no formatting",
    },
  },
];
