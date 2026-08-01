// UPLOAD family: <input type=file> single/multiple, hidden inputs, form
// validation, and drag-drop file zones.
//
// Fixture files live in ../pages/upload/fixtures and are passed as ABSOLUTE
// paths (both engines run on this machine; Playwright resolves relative paths
// against cwd, so absolute is the only portable choice).
// Drop-zone tasks dispatch a synthetic DragEvent carrying a DataTransfer with
// real File objects via `eval` — the standard way to exercise drop handlers
// without OS-level drags; it tests the engine's DataTransfer/File support.

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "..", "pages", "upload", "fixtures");
const P = (file) => ({ local: `upload/${file}` });

export default [
  // ---------------- single file input ----------------
  {
    id: "upload-single-name",
    category: "upload",
    source: P("single.html"),
    actions: [{ do: "upload", selector: "#file", files: [join(FIX, "hello.txt")] }],
    assert: {
      expression:
        "document.getElementById('file-name').textContent + '|' + document.getElementById('file-count').textContent",
      equals: "hello.txt|1 file",
    },
  },
  {
    id: "upload-single-size",
    category: "upload",
    source: P("single.html"),
    actions: [{ do: "upload", selector: "#file", files: [join(FIX, "hello.txt")] }],
    assert: {
      expression: "document.getElementById('file-size').textContent",
      equals: "11 bytes",
    },
  },
  {
    // The page reads the uploaded file with FileReader — the engine must plumb
    // real file BYTES through, not just metadata.
    id: "upload-read-content",
    category: "upload",
    source: P("single.html"),
    actions: [
      { do: "upload", selector: "#file", files: [join(FIX, "hello.txt")] },
      { do: "wait", ms: 500 },
    ],
    assert: {
      expression: "document.getElementById('content').textContent",
      equals: "hello steer",
    },
  },
  {
    id: "upload-replace-file",
    category: "upload",
    source: P("single.html"),
    actions: [
      { do: "upload", selector: "#file", files: [join(FIX, "hello.txt")] },
      { do: "upload", selector: "#file", files: [join(FIX, "data.json")] },
    ],
    assert: {
      expression:
        "document.getElementById('file-name').textContent + '|' + document.getElementById('file-count').textContent + '|' + document.getElementById('ev-count').textContent",
      equals: "data.json|1 file|2",
    },
  },
  {
    id: "upload-then-clear",
    category: "upload",
    source: P("single.html"),
    actions: [
      { do: "upload", selector: "#file", files: [join(FIX, "hello.txt")] },
      { do: "click", selector: "#clear" },
    ],
    assert: {
      expression:
        "document.getElementById('file-count').textContent + '|' + document.getElementById('file-name').textContent",
      equals: "no files|none",
    },
  },
  {
    // Visually-hidden input behind a styled label — the dominant real-world
    // upload pattern.
    id: "upload-hidden-input",
    category: "upload",
    source: P("single.html"),
    actions: [{ do: "upload", selector: "#hidden-file", files: [join(FIX, "hello.txt")] }],
    assert: {
      expression: "document.getElementById('hidden-name').textContent",
      equals: "hello.txt",
    },
  },

  // ---------------- multiple ----------------
  {
    id: "upload-multi-three",
    category: "upload",
    source: P("multi.html"),
    actions: [
      {
        do: "upload",
        selector: "#files",
        files: [join(FIX, "alpha.txt"), join(FIX, "beta.txt"), join(FIX, "gamma.txt")],
      },
    ],
    assert: {
      expression:
        "document.getElementById('names').textContent + '|' + document.getElementById('count').textContent",
      equals: "alpha.txt,beta.txt,gamma.txt|3",
    },
  },
  {
    // alpha=5B beta=4B gamma=5B -> 14 total.
    id: "upload-multi-total-size",
    category: "upload",
    source: P("multi.html"),
    actions: [
      {
        do: "upload",
        selector: "#files",
        files: [join(FIX, "alpha.txt"), join(FIX, "beta.txt"), join(FIX, "gamma.txt")],
      },
    ],
    assert: {
      expression: "document.getElementById('total').textContent",
      equals: "14",
    },
  },

  // ---------------- form flows ----------------
  {
    id: "upload-form-submit-no-file",
    category: "upload",
    source: P("form.html"),
    actions: [{ do: "click", selector: "#submit" }],
    assert: {
      expression: "document.getElementById('form-status').textContent",
      equals: "no file attached",
    },
  },
  {
    id: "upload-form-submit-with-file",
    category: "upload",
    source: P("form.html"),
    actions: [
      { do: "upload", selector: "#attachment", files: [join(FIX, "hello.txt")] },
      { do: "click", selector: "#submit" },
    ],
    assert: {
      expression: "document.getElementById('form-status').textContent",
      equals: "submitted:hello.txt",
    },
  },

  // ---------------- drag-drop zones ----------------
  {
    id: "upload-drop-single",
    category: "upload",
    source: P("dropzone.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const dt = new DataTransfer(); dt.items.add(new File(['hello steer'], 'dropped.txt', { type: 'text/plain' })); document.getElementById('zone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('zone-names').textContent + '|' + document.getElementById('zone-state').textContent",
      equals: "dropped.txt:11|dropped",
    },
  },
  {
    id: "upload-drop-multi",
    category: "upload",
    source: P("dropzone.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const dt = new DataTransfer(); dt.items.add(new File(['abc'], 'a.txt', { type: 'text/plain' })); dt.items.add(new File(['wxyz'], 'b.txt', { type: 'text/plain' })); document.getElementById('zone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()",
      },
    ],
    assert: {
      expression: "document.getElementById('zone-names').textContent",
      equals: "a.txt:3,b.txt:4",
    },
  },
  {
    // dragenter must flip the zone into its highlighted "over" state.
    id: "upload-drop-dragenter-highlight",
    category: "upload",
    source: P("dropzone.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { document.getElementById('zone').dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); return 1; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('zone-state').textContent + '|' + document.getElementById('zone').classList.contains('over')",
      equals: "over|true",
    },
  },
  {
    // The zone accepts only .txt: mixed drop must split accepted/rejected.
    id: "upload-drop-reject-non-txt",
    category: "upload",
    source: P("dropzone.html"),
    actions: [
      {
        do: "eval",
        expression:
          "(() => { const dt = new DataTransfer(); dt.items.add(new File(['MZ'], 'bad.exe', { type: 'application/octet-stream' })); dt.items.add(new File(['good'], 'good.txt', { type: 'text/plain' })); document.getElementById('zone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()",
      },
    ],
    assert: {
      expression:
        "document.getElementById('zone-names').textContent + '|' + document.getElementById('zone-rejected').textContent",
      equals: "good.txt:4|bad.exe",
    },
  },

  // ---------------- stable real site ----------------
  {
    // Real multipart POST: upload + submit, server echoes the file name back.
    id: "upload-real-the-internet",
    category: "upload",
    source: { url: "https://the-internet.herokuapp.com/upload" },
    actions: [
      { do: "upload", selector: "#file-upload", files: [join(FIX, "hello.txt")] },
      { do: "click", selector: "#file-submit" },
      { do: "wait", ms: 1500 },
    ],
    assert: {
      expression:
        "(() => { const el = document.getElementById('uploaded-files'); return el ? el.textContent.trim() : 'missing'; })()",
      contains: "hello.txt",
    },
  },
];
