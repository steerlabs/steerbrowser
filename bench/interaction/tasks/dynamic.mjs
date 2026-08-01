// DYNAMIC & ASYNC family: infinite scroll, lazy load, debounced autocomplete,
// live filters, virtualized lists, toasts, multi-step wizards, delayed
// (spinner -> content) flows. Local pages simulate network with setTimeout;
// a few tasks hit stable real sites for realism.
//
// Timing notes: local pages use 200-500ms simulated latencies, and every
// async assertion is preceded by a `wait` with 2-4x headroom so chromium
// (ground truth) is reliably ok.

const P = (file) => ({ local: `dynamic/${file}` });

export default [
  // ------------------------- infinite scroll -------------------------
  {
    // Window-scroll infinite scroll driven by a `scroll` event listener:
    // one scroll to the bottom must append a batch (30 -> 40 items).
    id: "dynamic-infinite-scroll-grow",
    category: "dynamic",
    source: P("infinite-scroll.html"),
    actions: [
      { do: "scroll", amount: 2400 },
      { do: "wait", ms: 900 },
    ],
    assert: { expression: "document.querySelectorAll('#list .item').length", gte: 40 },
  },
  {
    // Two bottom-hits -> two appended batches (>= 50 items).
    id: "dynamic-infinite-scroll-second-batch",
    category: "dynamic",
    source: P("infinite-scroll.html"),
    actions: [
      { do: "scroll", amount: 2400 },
      { do: "wait", ms: 900 },
      { do: "scroll", amount: 2400 },
      { do: "wait", ms: 900 },
    ],
    assert: { expression: "document.querySelectorAll('#list .item').length", gte: 50 },
  },
  {
    // IntersectionObserver-sentinel infinite scroll (the modern pattern):
    // scrolling the sentinel into view must trigger the async batch.
    id: "dynamic-infinite-sentinel-io",
    category: "dynamic",
    source: P("infinite-sentinel.html"),
    actions: [
      { do: "scroll", amount: 2400 },
      { do: "wait", ms: 1000 },
    ],
    assert: { expression: "document.querySelectorAll('#feed .card').length", gte: 40 },
  },

  // ------------------------- load-more button ------------------------
  {
    id: "dynamic-load-more-once",
    category: "dynamic",
    source: P("load-more.html"),
    actions: [
      { do: "click", selector: "#load-more" },
      { do: "wait", ms: 1200 },
    ],
    assert: { expression: "document.querySelectorAll('#list li').length", equals: 15 },
  },
  {
    // Second click only works once the button re-enables after the fake
    // fetch; status text is written by the async completion handler.
    id: "dynamic-load-more-twice-status",
    category: "dynamic",
    source: P("load-more.html"),
    actions: [
      { do: "click", selector: "#load-more" },
      { do: "wait", ms: 1200 },
      { do: "click", selector: "#load-more" },
      { do: "wait", ms: 1200 },
    ],
    assert: { expression: "document.getElementById('status').textContent", equals: "20 items loaded" },
  },

  // ------------------------ lazy-loaded content ----------------------
  {
    // Images 2.6k px down get src= only when IntersectionObserver fires.
    id: "dynamic-lazy-img-scroll",
    category: "dynamic",
    source: P("lazy-load.html"),
    actions: [
      { do: "scroll", amount: 2700 },
      { do: "wait", ms: 900 },
    ],
    assert: { expression: "document.querySelectorAll('#lazy-imgs img[src]').length", gte: 3 },
  },
  {
    // Negative control: without scrolling nothing may lazy-load (catches
    // engines whose IntersectionObserver claims everything is visible).
    id: "dynamic-lazy-img-untouched",
    category: "dynamic",
    source: P("lazy-load.html"),
    actions: [{ do: "wait", ms: 800 }],
    assert: { expression: "document.querySelectorAll('#lazy-imgs img[src]').length", equals: 0 },
  },
  {
    // A content section ~4.8k px down loads its body 200ms after it
    // scrolls into view (two scrolls needed to reach it).
    id: "dynamic-lazy-section-deep",
    category: "dynamic",
    source: P("lazy-load.html"),
    actions: [
      { do: "scroll", amount: 2700 },
      { do: "wait", ms: 400 },
      { do: "scroll", amount: 2700 },
      { do: "wait", ms: 1000 },
    ],
    assert: { expression: "document.getElementById('lazy-section').textContent", contains: "Lazy content loaded" },
  },

  // ------------------------- live search filter ----------------------
  {
    // Framework-style filter: matching items re-rendered via innerHTML.
    id: "dynamic-filter-rerender",
    category: "dynamic",
    source: P("live-filter.html"),
    actions: [{ do: "fill", selector: "#search", value: "ap" }],
    assert: {
      expression: "Array.from(document.querySelectorAll('#fruit-list li')).map(e => e.textContent).join('|')",
      equals: "Apple|Apricot|Grape",
    },
  },
  {
    // DOM-preserving filter: non-matches get [hidden] toggled instead.
    id: "dynamic-filter-hidden-attr",
    category: "dynamic",
    source: P("live-filter.html"),
    actions: [{ do: "fill", selector: "#search", value: "c" }],
    assert: { expression: "document.querySelectorAll('#veg-list li:not([hidden])').length", equals: 3 },
  },
  {
    // Clearing the query must restore the full list (fill with "").
    id: "dynamic-filter-clear",
    category: "dynamic",
    source: P("live-filter.html"),
    actions: [
      { do: "fill", selector: "#search", value: "ap" },
      { do: "wait", ms: 200 },
      { do: "fill", selector: "#search", value: "" },
    ],
    assert: { expression: "document.querySelectorAll('#fruit-list li').length", equals: 8 },
  },

  // ---------------------- debounced autocomplete ---------------------
  {
    // 250ms debounce + 250ms fake fetch after the last keystroke.
    id: "dynamic-autocomplete-debounce",
    category: "dynamic",
    source: P("autocomplete.html"),
    actions: [
      { do: "type", selector: "#country-box", value: "ja" },
      { do: "wait", ms: 1400 },
    ],
    assert: {
      expression: "Array.from(document.querySelectorAll('#sug li')).map(e => e.textContent).join('|')",
      equals: "Jamaica|Japan",
    },
  },
  {
    // Wait out the debounce, then click a suggestion from the async list.
    id: "dynamic-autocomplete-click-pick",
    category: "dynamic",
    source: P("autocomplete.html"),
    actions: [
      { do: "type", selector: "#country-box", value: "jap" },
      { do: "wait", ms: 1400 },
      { do: "click", selector: "#sug .sug-item" },
    ],
    assert: { expression: "document.getElementById('chosen').textContent", equals: "Japan" },
  },
  {
    // Keyboard flow: ArrowDown highlights the first async suggestion,
    // Enter commits it.
    id: "dynamic-autocomplete-keyboard",
    category: "dynamic",
    source: P("autocomplete.html"),
    actions: [
      { do: "type", selector: "#country-box", value: "ca" },
      { do: "wait", ms: 1400 },
      { do: "press", selector: "#country-box", key: "ArrowDown" },
      { do: "press", selector: "#country-box", key: "Enter" },
    ],
    assert: { expression: "document.getElementById('chosen').textContent", equals: "Cambodia" },
  },

  // ----------------------- virtualized list --------------------------
  {
    // Sanity: initial window renders row 0 but NOT row 500.
    id: "dynamic-virtual-initial",
    category: "dynamic",
    source: P("virtual-list.html"),
    actions: [{ do: "wait", ms: 300 }],
    assert: {
      expression: "(!!document.querySelector('#vrows [data-idx=\"0\"]')) + '|' + (!!document.querySelector('#vrows [data-idx=\"500\"]'))",
      equals: "true|false",
    },
  },
  {
    // Scroll the inner container 14000px: row 500 must enter the rendered
    // window and row 0 must leave it. (hover first so chromium's wheel
    // targets the container; steer routes by selector.)
    id: "dynamic-virtual-mid",
    category: "dynamic",
    source: P("virtual-list.html"),
    actions: [
      { do: "hover", selector: "#vbox" },
      { do: "scroll", selector: "#vbox", amount: 14000 },
      { do: "wait", ms: 500 },
    ],
    assert: {
      expression: "(!!document.querySelector('#vrows [data-idx=\"500\"]')) + '|' + (!!document.querySelector('#vrows [data-idx=\"0\"]'))",
      equals: "true|false",
    },
  },
  {
    // Overscroll clamps to the end: the very last row (9999) renders.
    id: "dynamic-virtual-bottom",
    category: "dynamic",
    source: P("virtual-list.html"),
    actions: [
      { do: "hover", selector: "#vbox" },
      { do: "scroll", selector: "#vbox", amount: 500000 },
      { do: "wait", ms: 500 },
    ],
    assert: { expression: "!!document.querySelector('#vrows [data-idx=\"9999\"]')", truthy: true },
  },

  // ----------------------------- toasts ------------------------------
  {
    id: "dynamic-toast-appears",
    category: "dynamic",
    source: P("toast.html"),
    actions: [{ do: "click", selector: "#save" }],
    assert: {
      expression: "Array.from(document.querySelectorAll('#toasts .toast')).map(t => t.textContent).join('|')",
      equals: "Saved",
    },
  },
  {
    // The toast auto-dismisses after 2s; after 2.8s it must be gone.
    id: "dynamic-toast-autodismiss",
    category: "dynamic",
    source: P("toast.html"),
    actions: [
      { do: "click", selector: "#save" },
      { do: "wait", ms: 2800 },
    ],
    assert: { expression: "document.querySelectorAll('#toasts .toast').length", equals: 0 },
  },
  {
    // Two triggers stack two toasts (both still alive inside the 2s TTL).
    id: "dynamic-toast-stack",
    category: "dynamic",
    source: P("toast.html"),
    actions: [
      { do: "click", selector: "#save" },
      { do: "click", selector: "#delete" },
    ],
    assert: {
      expression: "Array.from(document.querySelectorAll('#toasts .toast')).map(t => t.textContent).join('|')",
      equals: "Saved|Deleted",
    },
  },

  // -------------------------- multi-step wizard ----------------------
  {
    // Full happy path: fill step 1, advance, pick plan, advance, submit;
    // summary is written by an async (500ms) completion handler.
    id: "dynamic-wizard-complete",
    category: "dynamic",
    source: P("wizard.html"),
    actions: [
      { do: "fill", selector: "#name", value: "Ada Lovelace" },
      { do: "fill", selector: "#email", value: "ada@example.com" },
      { do: "click", selector: "#next1" },
      { do: "check", selector: "#plan-pro" },
      { do: "click", selector: "#next2" },
      { do: "click", selector: "#submit" },
      { do: "wait", ms: 1200 },
    ],
    assert: {
      expression: "document.getElementById('summary').textContent",
      equals: "Order complete: Ada Lovelace (ada@example.com) - plan PRO",
    },
  },
  {
    // Validation: advancing with empty fields surfaces the error message.
    id: "dynamic-wizard-validation",
    category: "dynamic",
    source: P("wizard.html"),
    actions: [{ do: "click", selector: "#next1" }],
    assert: { expression: "document.getElementById('err1').textContent", equals: "Name and email are required" },
  },
  {
    // Mid-flow state: after a valid step 1, step 1 hides and step 2 shows.
    id: "dynamic-wizard-step2-reveal",
    category: "dynamic",
    source: P("wizard.html"),
    actions: [
      { do: "fill", selector: "#name", value: "Grace" },
      { do: "fill", selector: "#email", value: "grace@example.com" },
      { do: "click", selector: "#next1" },
    ],
    assert: {
      expression: "document.getElementById('step1').hidden + '|' + document.getElementById('step2').hidden",
      equals: "true|false",
    },
  },

  // -------------------- delayed content (spinner) --------------------
  {
    // Click -> spinner -> 900ms later the result text lands.
    id: "dynamic-delayed-trigger",
    category: "dynamic",
    source: P("delayed-content.html"),
    actions: [
      { do: "click", selector: "#start" },
      { do: "wait", ms: 1800 },
    ],
    assert: { expression: "document.getElementById('result').textContent", equals: "Data ready: 42 records" },
  },
  {
    // Content that appears on its own 1.2s after load — no user action,
    // just waiting must be enough (background timers keep running).
    id: "dynamic-delayed-autoload",
    category: "dynamic",
    source: P("delayed-content.html"),
    actions: [{ do: "wait", ms: 2400 }],
    assert: { expression: "document.querySelectorAll('#auto-feed li').length", equals: 5 },
  },

  // --------------------------- real sites ----------------------------
  {
    // Element rendered into the DOM ~5s after clicking Start.
    id: "dynamic-site-dynloading2",
    category: "dynamic",
    source: { url: "https://the-internet.herokuapp.com/dynamic_loading/2" },
    actions: [
      { do: "click", selector: "#start button" },
      { do: "wait", ms: 8000 },
    ],
    assert: {
      expression: "document.getElementById('finish') ? document.getElementById('finish').textContent.trim() : ''",
      equals: "Hello World!",
    },
  },
  {
    // jscroll-powered infinite scroll: each bottom-hit appends a block.
    id: "dynamic-site-infinite-scroll",
    category: "dynamic",
    source: { url: "https://the-internet.herokuapp.com/infinite_scroll" },
    actions: [
      { do: "scroll", amount: 3000 },
      { do: "wait", ms: 1200 },
      { do: "scroll", amount: 3000 },
      { do: "wait", ms: 1200 },
      { do: "scroll", amount: 3000 },
      { do: "wait", ms: 1200 },
    ],
    assert: { expression: "document.querySelectorAll('.jscroll-added').length", gte: 3 },
  },
  {
    // AJAX infinite scroll (real XHR): 10 quotes per page, scrolling to
    // the bottom fetches the next page.
    id: "dynamic-site-quotes-scroll",
    category: "dynamic",
    source: { url: "https://quotes.toscrape.com/scroll" },
    actions: [
      { do: "scroll", amount: 4000 },
      { do: "wait", ms: 1500 },
      { do: "scroll", amount: 4000 },
      { do: "wait", ms: 1500 },
    ],
    assert: { expression: "document.querySelectorAll('.quote').length", gte: 11 },
  },
  {
    // Async control removal: click Remove, wait for the ajax-ish delay,
    // message lands when the checkbox is gone.
    id: "dynamic-site-dynamic-controls",
    category: "dynamic",
    source: { url: "https://the-internet.herokuapp.com/dynamic_controls" },
    actions: [
      { do: "click", selector: "#checkbox-example button" },
      { do: "wait", ms: 4000 },
    ],
    assert: {
      expression: "document.getElementById('message') ? document.getElementById('message').textContent : ''",
      contains: "gone",
    },
  },
  {
    // Dynamic DOM growth via onclick handlers: two Adds -> two Deletes.
    id: "dynamic-site-add-remove",
    category: "dynamic",
    source: { url: "https://the-internet.herokuapp.com/add_remove_elements/" },
    actions: [
      { do: "click", selector: "button[onclick='addElement()']" },
      { do: "click", selector: "button[onclick='addElement()']" },
    ],
    assert: { expression: "document.querySelectorAll('#elements .added-manually').length", equals: 2 },
  },
];
