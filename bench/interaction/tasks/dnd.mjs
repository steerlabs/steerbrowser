// DRAG & DROP / POINTER / CANVAS family.
//
// Covers the three mechanically different DnD styles a real page can use:
//   1. HTML5 native dnd (draggable=true + dragstart/dragover/drop events) —
//      pages/dnd/html5*.html, sortable*.html, kanban.html, swap.html.
//   2. Pointer/mouse-event DnD (mousedown -> mousemove -> mouseup, no dnd
//      API) — pages/dnd/pointer.html, splitter.html, canvas.html.
//   3. Real-world libraries (jQuery UI = mouse-based, SortableJS = HTML5,
//      the-internet = HTML5) via stable public demo pages.
// Every assertion checks the EFFECT of the drag (order, membership, position,
// width, painted pixels), never the input.
//
// NOTE: every drag action carries `selector` mirroring `from`. The harness's
// chromium adapter resolves a generic locator for all non-scroll actions
// before dispatching, and a drag has no `selector`/`text`/`role` of its own —
// without the mirror it throws "no locator on action" and the drag never
// runs. Steer is unaffected (its adapter overwrites selector with `from`).

export default [
  // ------------------------- HTML5 native dnd -------------------------
  {
    id: "dnd-h5-drop-into-zone",
    category: "dnd",
    source: { local: "dnd/html5.html" },
    actions: [{ do: "drag", selector: "#apple", from: "#apple", to: "#basket-a" }],
    assert: {
      expression: "document.getElementById('h5-status').textContent",
      equals: "apple:basket-a",
    },
  },
  {
    id: "dnd-h5-drop-second-zone",
    category: "dnd",
    source: { local: "dnd/html5.html" },
    actions: [{ do: "drag", selector: "#apple", from: "#apple", to: "#basket-b" }],
    assert: {
      expression:
        "document.getElementById('basket-b').contains(document.getElementById('apple')) && !document.getElementById('basket-a').contains(document.getElementById('apple'))",
      truthy: true,
    },
  },
  {
    id: "dnd-h5-datatransfer-payload",
    category: "dnd",
    source: { local: "dnd/html5.html" },
    actions: [{ do: "drag", selector: "#dt-chip", from: "#dt-chip", to: "#dt-zone" }],
    assert: {
      expression: "document.getElementById('dt-echo').textContent",
      equals: "steer-payload-42",
    },
  },
  {
    id: "dnd-h5-drag-to-trash",
    category: "dnd",
    source: { local: "dnd/html5.html" },
    actions: [{ do: "drag", selector: "#doc-2", from: "#doc-2", to: "#trash-zone" }],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#doc-list li')).map(li => li.id).join(',')",
      equals: "doc-1,doc-3",
    },
  },
  {
    id: "dnd-h5-event-order",
    category: "dnd",
    source: { local: "dnd/html5-edge.html" },
    actions: [{ do: "drag", selector: "#log-item", from: "#log-item", to: "#log-zone" }],
    assert: {
      expression: "document.getElementById('event-log').textContent",
      equals: "dragstart,dragenter,dragover,drop,dragend",
    },
  },
  {
    id: "dnd-h5-nested-drop-inner",
    category: "dnd",
    source: { local: "dnd/html5-edge.html" },
    actions: [{ do: "drag", selector: "#nest-chip", from: "#nest-chip", to: "#inner-zone" }],
    assert: {
      expression: "document.getElementById('nest-status').textContent",
      equals: "inner",
    },
  },
  {
    id: "dnd-h5-nested-drop-outer",
    category: "dnd",
    source: { local: "dnd/html5-edge.html" },
    actions: [{ do: "drag", selector: "#nest-chip", from: "#nest-chip", to: "#outer-zone" }],
    assert: {
      expression: "document.getElementById('nest-status').textContent",
      equals: "outer",
    },
  },
  {
    // A real browser never starts a drag from an element WITHOUT
    // draggable=true, so the guard zone must stay untouched.
    id: "dnd-h5-nondraggable-guard",
    category: "dnd",
    source: { local: "dnd/html5-edge.html" },
    actions: [{ do: "drag", selector: "#inert-chip", from: "#inert-chip", to: "#guard-zone" }],
    assert: {
      expression: "document.getElementById('guard-status').textContent",
      equals: "none",
    },
  },

  // ------------------- sortable list reorder (HTML5) -------------------
  {
    id: "dnd-sortable-move-down",
    category: "dnd",
    source: { local: "dnd/sortable.html" },
    actions: [{ do: "drag", selector: "#item-1", from: "#item-1", to: "#item-3" }],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#sort-list li')).map(li => li.dataset.k).join(',')",
      equals: "2,3,1,4",
    },
  },
  {
    id: "dnd-sortable-move-up",
    category: "dnd",
    source: { local: "dnd/sortable.html" },
    actions: [{ do: "drag", selector: "#item-4", from: "#item-4", to: "#item-2" }],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#sort-list li')).map(li => li.dataset.k).join(',')",
      equals: "1,4,2,3",
    },
  },
  {
    // Insertion side is decided from drop clientY vs the target row's
    // midpoint — the geometry most production sortables use.
    id: "dnd-sortable-midpoint",
    category: "dnd",
    source: { local: "dnd/sortable-pos.html" },
    actions: [{ do: "drag", selector: "#pos-1", from: "#pos-1", to: "#pos-3" }],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#pos-list li')).map(li => li.dataset.k).join(',')",
      equals: "2,3,1,4",
    },
  },

  // ------------------------------ kanban ------------------------------
  {
    id: "dnd-kanban-move-card",
    category: "dnd",
    source: { local: "dnd/kanban.html" },
    actions: [{ do: "drag", selector: "#card-a", from: "#card-a", to: "#col-2 .cards" }],
    assert: {
      expression:
        "['col-1','col-2','col-3'].map(id => Array.from(document.querySelectorAll('#' + id + ' .card')).map(c => c.id.replace('card-','')).join('')).join('|')",
      equals: "b|ca|d",
    },
  },
  {
    id: "dnd-kanban-two-moves",
    category: "dnd",
    source: { local: "dnd/kanban.html" },
    actions: [
      { do: "drag", selector: "#card-a", from: "#card-a", to: "#col-2 .cards" },
      { do: "drag", selector: "#card-b", from: "#card-b", to: "#col-3 .cards" },
    ],
    assert: {
      expression:
        "['col-1','col-2','col-3'].map(id => Array.from(document.querySelectorAll('#' + id + ' .card')).map(c => c.id.replace('card-','')).join('')).join('|')",
      equals: "|ca|db",
    },
  },
  {
    id: "dnd-kanban-empty-column",
    category: "dnd",
    source: { local: "dnd/kanban.html" },
    actions: [{ do: "drag", selector: "#card-d", from: "#card-d", to: "#col-2 .cards" }],
    assert: {
      expression:
        "document.querySelectorAll('#col-3 .card').length === 0 && !document.getElementById('empty-3').hidden",
      truthy: true,
    },
  },

  // ---------------------------- tile swap -----------------------------
  {
    id: "dnd-swap-far-tiles",
    category: "dnd",
    source: { local: "dnd/swap.html" },
    actions: [{ do: "drag", selector: "#tile-a", from: "#tile-a", to: "#tile-d" }],
    assert: {
      expression: "document.getElementById('swap-order').textContent",
      equals: "d,b,c,a",
    },
  },
  {
    id: "dnd-swap-adjacent-tiles",
    category: "dnd",
    source: { local: "dnd/swap.html" },
    actions: [{ do: "drag", selector: "#tile-b", from: "#tile-b", to: "#tile-c" }],
    assert: {
      expression: "document.getElementById('swap-order').textContent",
      equals: "a,c,b,d",
    },
  },

  // ------------------- pointer/mouse DnD (no dnd API) ------------------
  {
    id: "dnd-pointer-drop-in-zone",
    category: "dnd",
    source: { local: "dnd/pointer.html" },
    actions: [{ do: "drag", selector: "#pbox", from: "#pbox", to: "#pzone" }],
    assert: {
      expression: "document.getElementById('p-status').textContent",
      equals: "in-zone",
    },
  },
  {
    id: "dnd-pointer-mouse-move-box",
    category: "dnd",
    source: { local: "dnd/pointer.html" },
    actions: [{ do: "drag", selector: "#mbox", from: "#mbox", to: "#mtarget" }],
    assert: {
      expression: "parseInt(document.getElementById('mbox').style.left || '0', 10)",
      gte: 300,
    },
  },
  {
    id: "dnd-pointer-slider-thumb",
    category: "dnd",
    source: { local: "dnd/pointer.html" },
    actions: [{ do: "drag", selector: "#pthumb", from: "#pthumb", to: "#p70" }],
    assert: {
      expression: "Number(document.getElementById('pval').textContent)",
      gte: 60,
    },
  },
  {
    id: "dnd-pointer-drag-to-trash",
    category: "dnd",
    source: { local: "dnd/pointer.html" },
    actions: [{ do: "drag", selector: "#pfile-1", from: "#pfile-1", to: "#ptrash" }],
    assert: {
      expression: "document.getElementById('pfile-count').textContent",
      equals: "1",
    },
  },

  // ------------------------ splitter / resize -------------------------
  {
    id: "dnd-splitter-widen-left",
    category: "dnd",
    source: { local: "dnd/splitter.html" },
    actions: [{ do: "drag", selector: "#divider", from: "#divider", to: "#mark-520" }],
    assert: {
      expression:
        "parseInt(getComputedStyle(document.getElementById('pane-left')).width, 10)",
      gte: 450,
    },
  },
  {
    id: "dnd-resize-corner-handle",
    category: "dnd",
    source: { local: "dnd/splitter.html" },
    actions: [{ do: "drag", selector: "#rhandle", from: "#rhandle", to: "#rtarget" }],
    assert: {
      expression:
        "(() => { const r = document.getElementById('rpanel').getBoundingClientRect(); return r.width >= 280 && r.height >= 180; })()",
      truthy: true,
    },
  },

  // ------------------------------ canvas ------------------------------
  {
    // Free-draw: press inside the canvas, move, release; assert the canvas
    // is no longer blank by counting painted (non-transparent) pixels.
    id: "dnd-canvas-freedraw",
    category: "dnd",
    source: { local: "dnd/canvas.html" },
    actions: [{ do: "drag", selector: "#pad-start", from: "#pad-start", to: "#pad-end" }],
    assert: {
      expression:
        "(() => { const c = document.getElementById('pad'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) { if (d[i] > 0) n++; } return n; })()",
      gte: 100,
    },
  },
  {
    // Object drag on canvas: hit-test in mousedown, reposition on mousemove.
    // Asserts the JS position state so it isolates the POINTER pipeline from
    // canvas rasterization support.
    id: "dnd-canvas-move-object",
    category: "dnd",
    source: { local: "dnd/canvas.html" },
    actions: [{ do: "drag", selector: "#grab", from: "#grab", to: "#dropspot" }],
    assert: { expression: "window.__SQ.x", gte: 250 },
  },

  // ---------------------------- real sites ----------------------------
  {
    // Classic HTML5 dnd demo: dragging column A onto B swaps their content.
    id: "dnd-real-herokuapp-columns",
    category: "dnd",
    source: { url: "https://the-internet.herokuapp.com/drag_and_drop" },
    actions: [
      { do: "drag", selector: "#column-a", from: "#column-a", to: "#column-b" },
      { do: "wait", ms: 300 },
    ],
    assert: {
      expression: "document.querySelector('#column-a header').textContent.trim()",
      equals: "B",
    },
  },
  {
    // jQuery UI droppable (mouse-event based drag, not HTML5 dnd).
    id: "dnd-real-jqueryui-droppable",
    category: "dnd",
    source: { url: "https://jqueryui.com/resources/demos/droppable/default.html" },
    actions: [
      { do: "drag", selector: "#draggable", from: "#draggable", to: "#droppable" },
      { do: "wait", ms: 400 },
    ],
    assert: {
      expression: "document.getElementById('droppable').textContent",
      contains: "Dropped",
    },
  },
  {
    // jQuery UI draggable: any successful mouse drag sets inline left/top.
    id: "dnd-real-jqueryui-draggable",
    category: "dnd",
    source: { url: "https://jqueryui.com/resources/demos/draggable/default.html" },
    actions: [
      { do: "drag", selector: "#draggable", from: "#draggable", to: "body" },
      { do: "wait", ms: 400 },
    ],
    assert: {
      expression: "(document.getElementById('draggable').style.left || '') !== ''",
      truthy: true,
    },
  },
  {
    // jQuery UI sortable: drag Item 3 UP onto Item 1 so it leads the list.
    // (Upward is the single-jump-reliable direction for this widget: a
    // one-step downward dragTo does not cross jQuery UI's intersection
    // threshold, verified empirically against real chromium.)
    id: "dnd-real-jqueryui-sortable",
    category: "dnd",
    source: { url: "https://jqueryui.com/resources/demos/sortable/default.html" },
    actions: [
      { do: "drag", selector: "#sortable li:nth-child(3)", from: "#sortable li:nth-child(3)", to: "#sortable li:nth-child(1)" },
      { do: "wait", ms: 500 },
    ],
    assert: {
      expression: "document.querySelector('#sortable li').textContent.trim()",
      equals: "Item 3",
    },
  },
  {
    // SortableJS official demo (HTML5 dnd with coordinate-based placement).
    id: "dnd-real-sortablejs-list",
    category: "dnd",
    source: { url: "https://sortablejs.github.io/Sortable/" },
    actions: [
      { do: "drag", selector: "#example1 .list-group-item:nth-child(1)", from: "#example1 .list-group-item:nth-child(1)", to: "#example1 .list-group-item:nth-child(3)" },
      { do: "wait", ms: 600 },
    ],
    assert: {
      expression: "document.querySelector('#example1 .list-group-item').textContent.trim()",
      equals: "Item 2",
    },
  },
];
