// SHADOW DOM family: web components with open and closed shadow roots.
//
// Open roots: CSS/text/role locators must PIERCE the shadow boundary (Playwright
// does this natively — ground truth); assertions read state back through
// `element.shadowRoot`.
// Closed roots: nothing can query inside, so interactions go through the HOST
// (hit-testing at the host's box lands on shadow content; delegatesFocus routes
// typing) and components reflect state to host attributes for assertions.

const P = (file) => ({ local: `shadow/${file}` });

export default [
  // ---------------- open shadow roots: locator piercing ----------------
  {
    id: "shadow-open-click-pierce",
    category: "shadow",
    source: P("components.html"),
    actions: [
      { do: "click", selector: "#inc-btn" },
      { do: "click", selector: "#inc-btn" },
      { do: "click", selector: "#inc-btn" },
    ],
    assert: {
      expression:
        "document.getElementById('counter').shadowRoot.getElementById('count').textContent",
      equals: "3",
    },
  },
  {
    id: "shadow-open-fill-pierce",
    category: "shadow",
    source: P("components.html"),
    actions: [{ do: "fill", selector: "#sh-name", value: "Ada" }],
    assert: {
      expression:
        "document.getElementById('name-card').getAttribute('name') + '|' + document.getElementById('name-card').shadowRoot.getElementById('sh-echo').textContent",
      equals: "Ada|Ada",
    },
  },
  {
    // Two shadow trees deep: x-outer's root contains x-inner, whose root has
    // the button.
    id: "shadow-nested-deep-click",
    category: "shadow",
    source: P("components.html"),
    actions: [{ do: "click", selector: "#deep-btn" }],
    assert: {
      expression:
        "document.getElementById('outer').shadowRoot.getElementById('inner').shadowRoot.getElementById('deep-count').textContent",
      equals: "1",
    },
  },
  {
    // Spec fidelity: a document-level listener must see the RETARGETED event —
    // target is the host element, never the inner button.
    id: "shadow-event-retargeting",
    category: "shadow",
    source: P("components.html"),
    actions: [{ do: "click", selector: "#inc-btn" }],
    assert: {
      expression: "document.getElementById('retarget-log').textContent",
      equals: "X-COUNTER",
    },
  },
  {
    id: "shadow-text-locator-pierce",
    category: "shadow",
    source: P("widgets.html"),
    actions: [{ do: "click", text: "Add to cart" }],
    assert: {
      expression:
        "document.getElementById('cart').shadowRoot.getElementById('cart-n').textContent",
      equals: "1",
    },
  },
  {
    id: "shadow-role-locator-pierce",
    category: "shadow",
    source: P("widgets.html"),
    actions: [
      { do: "click", role: "button", label: "Add to cart" },
      { do: "click", role: "button", label: "Add to cart" },
    ],
    assert: {
      expression:
        "document.getElementById('cart').shadowRoot.getElementById('cart-n').textContent",
      equals: "2",
    },
  },

  // ---------------- form controls inside open roots ----------------
  {
    id: "shadow-select-inside",
    category: "shadow",
    source: P("widgets.html"),
    actions: [{ do: "select", selector: "#sh-select", value: "green" }],
    assert: {
      expression:
        "document.getElementById('picker').shadowRoot.getElementById('sel-echo').textContent + '|' + document.getElementById('picker').shadowRoot.getElementById('sh-select').value",
      equals: "green|green",
    },
  },
  {
    id: "shadow-checkbox-inside",
    category: "shadow",
    source: P("widgets.html"),
    actions: [{ do: "check", selector: "#sh-check" }],
    assert: {
      expression:
        "document.getElementById('agree').shadowRoot.getElementById('chk-state').textContent",
      equals: "checked",
    },
  },
  {
    // Component reflects internal interaction onto its host attribute.
    id: "shadow-host-attribute-toggle",
    category: "shadow",
    source: P("widgets.html"),
    actions: [{ do: "click", selector: "#tg-btn" }],
    assert: {
      expression: "document.getElementById('toggle').hasAttribute('active')",
      equals: true,
    },
  },

  // ---------------- closed shadow roots ----------------
  {
    id: "shadow-closed-host-click",
    category: "shadow",
    source: P("closed.html"),
    actions: [{ do: "click", selector: "#secret" }],
    assert: {
      expression: "document.getElementById('secret').getAttribute('count')",
      equals: "1",
    },
  },
  {
    id: "shadow-closed-click-thrice",
    category: "shadow",
    source: P("closed.html"),
    actions: [
      { do: "click", selector: "#secret" },
      { do: "click", selector: "#secret" },
      { do: "click", selector: "#secret" },
    ],
    assert: {
      expression: "document.getElementById('secret').getAttribute('count')",
      equals: "3",
    },
  },
  {
    // delegatesFocus: clicking/typing on the host must land in the closed
    // root's <input>; the component mirrors it to a host attribute.
    id: "shadow-closed-delegates-focus-type",
    category: "shadow",
    source: P("closed.html"),
    actions: [
      { do: "click", selector: "#pin" },
      { do: "type", selector: "#pin", value: "9876" },
    ],
    assert: {
      expression: "document.getElementById('pin').getAttribute('value')",
      equals: "9876",
    },
  },
  {
    // Spec fidelity: closed roots must NOT be exposed via element.shadowRoot.
    id: "shadow-closed-root-hidden",
    category: "shadow",
    source: P("closed.html"),
    actions: [{ do: "wait", ms: 200 }],
    assert: {
      expression: "document.getElementById('secret').shadowRoot === null",
      equals: true,
    },
  },

  // ---------------- slots ----------------
  {
    // Clicking slotted light-DOM content must propagate through the slot into
    // the shadow tree (flattened tree event path).
    id: "shadow-slot-click-through",
    category: "shadow",
    source: P("slots.html"),
    actions: [{ do: "click", selector: "#slot-btn" }],
    assert: {
      expression:
        "document.getElementById('card').shadowRoot.getElementById('slot-status').textContent",
      equals: "clicked-via-slot",
    },
  },
  {
    id: "shadow-slot-assigned-count",
    category: "shadow",
    source: P("slots.html"),
    actions: [{ do: "wait", ms: 200 }],
    assert: {
      expression:
        "document.getElementById('card').shadowRoot.querySelector('slot').assignedElements().length",
      equals: 2,
    },
  },

  // ---------------- stable real site ----------------
  {
    // Custom elements + shadow roots must upgrade on a real page.
    id: "shadow-real-the-internet",
    category: "shadow",
    source: { url: "https://the-internet.herokuapp.com/shadowdom" },
    actions: [{ do: "wait", ms: 600 }],
    assert: {
      expression:
        "[...document.querySelectorAll('my-paragraph')].filter((p) => p.shadowRoot).length",
      gte: 1,
    },
  },
];
