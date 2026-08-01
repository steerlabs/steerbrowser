// Text entry & editing interaction tasks.
// Local pages under ../pages/forms/; a few stable public URLs for realism.

export default [
  // ---- basic input types (local) ----
  {
    id: "forms-text-basic",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#text", value: "Ada Lovelace" }],
    assert: {
      expression: "document.getElementById('text-echo').textContent",
      equals: "Ada Lovelace",
    },
  },
  {
    id: "forms-email-valid",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#email", value: "ada@example.com" }],
    assert: {
      expression:
        "document.getElementById('email-echo').textContent + '|' + document.getElementById('email-valid').textContent",
      equals: "ada@example.com|valid",
    },
  },
  {
    id: "forms-email-invalid",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#email", value: "not-an-email" }],
    assert: {
      expression:
        "document.getElementById('email-echo').textContent + '|' + document.getElementById('email-valid').textContent",
      equals: "not-an-email|invalid",
    },
  },
  {
    id: "forms-password-echo-len",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#password", value: "s3cret!" }],
    assert: {
      expression:
        "document.getElementById('password-echo').textContent + '|' + document.getElementById('password-len').textContent",
      equals: "s3cret!|7",
    },
  },
  {
    id: "forms-number-fill",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#number", value: "42" }],
    assert: {
      expression: "document.getElementById('number-echo').textContent",
      equals: "42",
    },
  },
  {
    id: "forms-search-fill",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#search", value: "steerbrowser" }],
    assert: {
      expression: "document.getElementById('search-echo').textContent",
      equals: "steerbrowser",
    },
  },
  {
    id: "forms-tel-fill",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#tel", value: "+1-555-0199" }],
    assert: {
      expression: "document.getElementById('tel-echo').textContent",
      equals: "+1-555-0199",
    },
  },
  {
    id: "forms-url-valid",
    category: "forms",
    source: { local: "forms/inputs.html" },
    actions: [{ do: "fill", selector: "#url", value: "https://example.com/path" }],
    assert: {
      expression:
        "document.getElementById('url-echo').textContent + '|' + document.getElementById('url-valid').textContent",
      equals: "https://example.com/path|valid",
    },
  },

  // ---- textarea ----
  {
    id: "forms-textarea-multiline",
    category: "forms",
    source: { local: "forms/textarea.html" },
    actions: [{ do: "fill", selector: "#notes", value: "line one\nline two\nline three" }],
    assert: {
      expression:
        "document.getElementById('notes-echo').textContent === 'line one\\nline two\\nline three' && document.getElementById('notes-lines').textContent",
      equals: "3",
    },
  },
  {
    id: "forms-textarea-maxlength",
    category: "forms",
    source: { local: "forms/textarea.html" },
    // maxlength=20; fill longer string — browser should clamp.
    actions: [{ do: "fill", selector: "#bio", value: "abcdefghijklmnopqrstuvwxyz" }],
    assert: {
      expression:
        "document.getElementById('bio-echo').textContent.length + '|' + document.getElementById('bio-len').textContent + '|' + document.getElementById('bio').value",
      equals: "20|20|abcdefghijklmnopqrst",
    },
  },

  // ---- clear + placeholder locator ----
  {
    id: "forms-clear-field",
    category: "forms",
    source: { local: "forms/clear-and-placeholder.html" },
    actions: [{ do: "fill", selector: "#query", value: "" }],
    assert: {
      expression:
        "document.getElementById('query-echo').textContent + '|' + document.getElementById('status').textContent",
      equals: "|cleared",
    },
  },
  {
    id: "forms-placeholder-fill",
    category: "forms",
    source: { local: "forms/clear-and-placeholder.html" },
    actions: [{ do: "fill", placeholder: "Enter nickname", value: "Byte" }],
    assert: {
      expression: "document.getElementById('nick-echo').textContent",
      equals: "nick=Byte",
    },
  },
  // ---- contenteditable ----
  {
    id: "forms-contenteditable-type",
    category: "forms",
    source: { local: "forms/contenteditable.html" },
    actions: [
      { do: "click", selector: "#editor" },
      { do: "type", selector: "#editor", value: "Hello editable" },
    ],
    assert: {
      expression:
        "document.getElementById('editor').textContent.trim() + '|' + document.getElementById('echo').textContent + '|' + document.getElementById('len').textContent",
      equals: "Hello editable|Hello editable|14",
    },
  },
  // ---- multi-field submit ----
  {
    id: "forms-multi-field-submit",
    category: "forms",
    source: { local: "forms/multi-field.html" },
    actions: [
      { do: "fill", selector: "#first", value: "Ada" },
      { do: "fill", selector: "#last", value: "Lovelace" },
      { do: "fill", selector: "#age", value: "36" },
      { do: "fill", selector: "#city", value: "London" },
      { do: "click", selector: "#submit" },
    ],
    assert: {
      expression: "document.getElementById('result').textContent",
      equals: "Ada Lovelace | age=36 | city=London",
    },
  },
  {
    id: "forms-multi-field-label-locator",
    category: "forms",
    source: { local: "forms/multi-field.html" },
    actions: [
      { do: "fill", label: "First name", value: "Grace" },
      { do: "fill", label: "Last name", value: "Hopper" },
      { do: "fill", label: "Age", value: "85" },
      { do: "fill", label: "City", value: "Arlington" },
      { do: "click", selector: "#submit" },
    ],
    assert: {
      expression: "document.getElementById('result').textContent",
      equals: "Grace Hopper | age=85 | city=Arlington",
    },
  },

  // ---- React-style controlled input (event fidelity) ----
  {
    id: "forms-controlled-input",
    category: "forms",
    source: { local: "forms/controlled.html" },
    actions: [
      { do: "fill", selector: "#controlled", value: "tim" },
      { do: "wait", ms: 120 },
    ],
    assert: {
      expression:
        "document.getElementById('state').textContent + '|' + document.getElementById('echo').textContent + '|' + document.getElementById('upper').textContent",
      equals: "tim|Hello tim|TIM",
    },
  },
  {
    id: "forms-controlled-type",
    category: "forms",
    source: { local: "forms/controlled.html" },
    actions: [
      { do: "click", selector: "#controlled" },
      { do: "type", selector: "#controlled", value: "agent" },
      { do: "wait", ms: 120 },
    ],
    assert: {
      expression:
        "document.getElementById('state').textContent + '|' + document.getElementById('upper').textContent",
      equals: "agent|AGENT",
    },
  },

  // ---- character counter ----
  {
    id: "forms-char-counter",
    category: "forms",
    source: { local: "forms/counter.html" },
    actions: [{ do: "fill", selector: "#tweet", value: "Hello world" }],
    assert: {
      expression:
        "document.getElementById('counter').textContent + '|' + document.getElementById('remaining').textContent",
      equals: "11 / 50|39 remaining",
    },
  },
  {
    id: "forms-char-counter-at-limit",
    category: "forms",
    source: { local: "forms/counter.html" },
    actions: [
      {
        do: "fill",
        selector: "#tweet",
        value: "12345678901234567890123456789012345678901234567890",
      },
    ],
    assert: {
      expression:
        "document.getElementById('counter').textContent + '|' + document.getElementById('remaining').textContent + '|' + document.getElementById('tweet').value.length",
      equals: "50 / 50|0 remaining|50",
    },
  },

  // ---- required validation ----
  {
    id: "forms-required-empty-submit",
    category: "forms",
    source: { local: "forms/validation.html" },
    actions: [{ do: "click", selector: "#submit" }],
    assert: {
      expression:
        "document.getElementById('username-error').textContent + '|' + document.getElementById('email-error').textContent + '|' + document.getElementById('status').textContent",
      equals: "Username is required|Email is required|invalid",
    },
  },
  {
    id: "forms-required-valid-submit",
    category: "forms",
    source: { local: "forms/validation.html" },
    actions: [
      { do: "fill", selector: "#username", value: "ada" },
      { do: "fill", selector: "#email", value: "ada@example.com" },
      { do: "click", selector: "#submit" },
    ],
    assert: {
      expression: "document.getElementById('status').textContent",
      equals: "ok:ada:ada@example.com",
    },
  },
  {
    id: "forms-required-bad-email",
    category: "forms",
    source: { local: "forms/validation.html" },
    actions: [
      { do: "fill", selector: "#username", value: "ada" },
      { do: "fill", selector: "#email", value: "nope" },
      { do: "click", selector: "#submit" },
    ],
    assert: {
      expression:
        "document.getElementById('email-error').textContent + '|' + document.getElementById('status').textContent",
      equals: "Enter a valid email|invalid",
    },
  },

  // ---- typeahead / filter ----
  {
    id: "forms-typeahead-filter",
    category: "forms",
    source: { local: "forms/typeahead.html" },
    actions: [{ do: "fill", selector: "#filter", value: "ap" }],
    assert: {
      // "grape" also contains the substring "ap"
      expression:
        "document.getElementById('count').textContent + '|' + document.getElementById('visible-names').textContent",
      equals: "3 shown|apple,apricot,grape",
    },
  },
  {
    id: "forms-typeahead-narrow",
    category: "forms",
    source: { local: "forms/typeahead.html" },
    actions: [{ do: "fill", placeholder: "Type to filter…", value: "blue" }],
    assert: {
      expression:
        "document.getElementById('count').textContent + '|' + document.getElementById('visible-names').textContent",
      equals: "1 shown|blueberry",
    },
  },
  {
    id: "forms-typeahead-clear-shows-all",
    category: "forms",
    source: { local: "forms/typeahead.html" },
    actions: [
      { do: "fill", selector: "#filter", value: "zzz" },
      { do: "fill", selector: "#filter", value: "" },
    ],
    assert: {
      expression: "document.getElementById('count').textContent",
      equals: "8 shown",
    },
  },

  // ---- sequential typing (keydown fidelity) ----
  {
    id: "forms-type-keydown-count",
    category: "forms",
    source: { local: "forms/type-vs-fill.html" },
    actions: [
      { do: "click", selector: "#typed" },
      { do: "type", selector: "#typed", value: "hi" },
    ],
    assert: {
      expression:
        "document.getElementById('typed-echo').textContent + '|' + document.getElementById('key-count').textContent",
      equals: "hi|2",
    },
  },

  // ---- stable real sites ----
  {
    id: "forms-real-internet-number",
    category: "forms",
    source: { url: "https://the-internet.herokuapp.com/inputs" },
    actions: [
      { do: "fill", selector: "input[type='number']", value: "99" },
    ],
    assert: {
      expression: "document.querySelector(\"input[type='number']\").value",
      equals: "99",
    },
  },
  {
    id: "forms-real-duckduckgo-search",
    category: "forms",
    source: { url: "https://html.duckduckgo.com/html/" },
    actions: [
      { do: "fill", selector: "input[name='q']", value: "opensteer browser" },
    ],
    assert: {
      expression: "document.querySelector(\"input[name='q']\").value",
      equals: "opensteer browser",
    },
  },
  {
    id: "forms-real-httpbin-custname",
    category: "forms",
    source: { url: "https://httpbin.org/forms/post" },
    actions: [
      { do: "fill", selector: "input[name='custname']", value: "Ada Lovelace" },
      { do: "fill", selector: "input[name='custtel']", value: "555-0100" },
      { do: "fill", selector: "input[name='custemail']", value: "ada@example.com" },
    ],
    assert: {
      expression:
        "document.querySelector(\"input[name='custname']\").value + '|' + document.querySelector(\"input[name='custtel']\").value + '|' + document.querySelector(\"input[name='custemail']\").value",
      equals: "Ada Lovelace|555-0100|ada@example.com",
    },
  },
  {
    id: "forms-real-w3schools-filter",
    category: "forms",
    // Stable howto demo: filter runs on keyup, so sequential type is required.
    source: { url: "https://www.w3schools.com/howto/howto_js_filter_lists.asp" },
    actions: [
      { do: "click", selector: "#myInput" },
      { do: "type", selector: "#myInput", value: "cal" },
      { do: "wait", ms: 300 },
    ],
    assert: {
      expression:
        "[...document.querySelectorAll('#myUL li')].filter(li => getComputedStyle(li).display !== 'none').map(li => li.textContent.trim()).join('|')",
      equals: "Calvin",
    },
  },
];