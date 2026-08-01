// Choice controls: checkboxes (single/group/select-all), radio groups, native
// selects (value/label/optgroup/multiple), datalist, ARIA dropdown/listbox/
// combobox, toggle switch, segmented control — plus a few stable real sites.
//
// Assertions check the EFFECT of the interaction (event-driven echoes, counts,
// aria-checked / aria-selected / aria-pressed), mostly as pipe-joined strings
// so they stay JSON-safe across both engines.

export default [
  // ------------------------- checkboxes (local) -------------------------
  {
    id: "choice-checkbox-check",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    actions: [{ do: "check", selector: "#news" }],
    // echo only updates if a real `change` event fired
    assert: {
      expression: "document.getElementById('news').checked + '|' + document.getElementById('news-state').textContent",
      equals: "true|on",
    },
  },
  {
    id: "choice-checkbox-uncheck",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    actions: [{ do: "uncheck", selector: "#promo" }],
    assert: {
      expression: "document.getElementById('promo').checked + '|' + document.getElementById('promo-state').textContent",
      equals: "false|off",
    },
  },
  {
    id: "choice-checkbox-click-toggle",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    // raw click on the input (not the semantic check action)
    actions: [{ do: "click", selector: "#tos" }],
    assert: {
      expression: "document.getElementById('tos').checked + '|' + document.getElementById('tos-state').textContent",
      equals: "true|on",
    },
  },
  {
    id: "choice-checkbox-label-click",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    // clicking the <label for> must activate the associated checkbox
    actions: [{ do: "click", selector: "#terms-label" }],
    assert: {
      expression: "document.getElementById('terms').checked + '|' + document.getElementById('terms-state').textContent",
      equals: "true|on",
    },
  },
  {
    id: "choice-checkbox-group-two",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    actions: [
      { do: "check", selector: "#fruit-apple" },
      { do: "check", selector: "#fruit-mango" },
    ],
    assert: {
      expression: "document.getElementById('fruit-summary').textContent + '|' + document.getElementById('fruit-count').textContent",
      equals: "apple,mango|2",
    },
  },
  {
    id: "choice-checkbox-group-mixed",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    // check three, then uncheck one of them again
    actions: [
      { do: "check", selector: "#fruit-apple" },
      { do: "check", selector: "#fruit-banana" },
      { do: "check", selector: "#fruit-kiwi" },
      { do: "uncheck", selector: "#fruit-banana" },
    ],
    assert: {
      expression: "document.getElementById('fruit-summary').textContent + '|' + document.getElementById('fruit-count').textContent",
      equals: "apple,kiwi|2",
    },
  },
  {
    id: "choice-selectall-check-all",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    // master checkbox must fan out to all 4 children via its change handler
    actions: [{ do: "check", selector: "#toy-all" }],
    assert: {
      expression: "document.getElementById('toy-count').textContent + '|' + document.getElementById('toy-master').textContent",
      equals: "4|on",
    },
  },
  {
    id: "choice-selectall-uncheck-child",
    category: "choice",
    source: { local: "choice/checkboxes.html" },
    // unchecking a child after select-all must flip master to indeterminate
    actions: [
      { do: "check", selector: "#toy-all" },
      { do: "uncheck", selector: "#toy-car" },
    ],
    assert: {
      expression: "document.getElementById('toy-count').textContent + '|' + document.getElementById('toy-master').textContent",
      equals: "3|mixed",
    },
  },

  // ------------------------- radio groups (local) -------------------------
  {
    id: "choice-radio-pick",
    category: "choice",
    source: { local: "choice/radios.html" },
    actions: [{ do: "check", selector: "#ship-exp" }],
    assert: {
      expression:
        "document.getElementById('ship-echo').textContent + '|' + " +
        "Array.from(document.querySelectorAll('#ship-group input')).filter(r => r.checked).map(r => r.value).join(',')",
      equals: "express|express",
    },
  },
  {
    id: "choice-radio-switch",
    category: "choice",
    source: { local: "choice/radios.html" },
    // picking a second radio must deselect the first (exactly one checked)
    actions: [
      { do: "check", selector: "#ship-std" },
      { do: "check", selector: "#ship-ovr" },
    ],
    assert: {
      expression:
        "document.getElementById('ship-echo').textContent + '|' + " +
        "Array.from(document.querySelectorAll('#ship-group input')).filter(r => r.checked).map(r => r.value).join(',') + '|' + " +
        "document.getElementById('ship-picks').textContent",
      equals: "overnight|overnight|2",
    },
  },
  {
    id: "choice-radio-by-role",
    category: "choice",
    source: { local: "choice/radios.html" },
    // locate by ARIA role + accessible name instead of CSS
    actions: [{ do: "check", role: "radio", label: "Express" }],
    assert: {
      expression:
        "document.getElementById('ship-echo').textContent + '|' + " +
        "Array.from(document.querySelectorAll('#ship-group input')).filter(r => r.checked).map(r => r.value).join(',')",
      equals: "express|express",
    },
  },
  {
    id: "choice-radio-arrow-key",
    category: "choice",
    source: { local: "choice/radios.html" },
    // native radio-group keyboard behavior: ArrowDown moves AND checks next
    actions: [{ do: "press", selector: "#ship-std", key: "ArrowDown" }],
    assert: {
      expression:
        "document.getElementById('ship-echo').textContent + '|' + " +
        "Array.from(document.querySelectorAll('#ship-group input')).filter(r => r.checked).map(r => r.value).join(',')",
      equals: "express|express",
    },
  },

  // ------------------------ native selects (local) ------------------------
  {
    id: "choice-select-by-value",
    category: "choice",
    source: { local: "choice/selects.html" },
    actions: [{ do: "select", selector: "#color", value: "blue" }],
    assert: {
      expression: "document.getElementById('color-echo').textContent + '|' + document.getElementById('color-changes').textContent",
      equals: "blue|1",
    },
  },
  {
    id: "choice-select-by-label",
    category: "choice",
    source: { local: "choice/selects.html" },
    // "Green" is the visible label; the option value is "green"
    actions: [{ do: "select", selector: "#color", value: "Green" }],
    assert: {
      expression: "document.getElementById('color-echo').textContent + '|' + document.getElementById('color-changes').textContent",
      equals: "green|1",
    },
  },
  {
    id: "choice-select-optgroup",
    category: "choice",
    source: { local: "choice/selects.html" },
    actions: [{ do: "select", selector: "#car", value: "tesla" }],
    assert: {
      expression: "document.getElementById('car-echo').textContent + '|' + document.getElementById('car').value",
      equals: "tesla|tesla",
    },
  },
  {
    id: "choice-select-multiple-array",
    category: "choice",
    source: { local: "choice/selects.html" },
    // one select action carrying two values into a <select multiple>
    actions: [{ do: "select", selector: "#sports", value: ["swim", "bike"] }],
    assert: {
      expression: "document.getElementById('sports-echo').textContent + '|' + document.getElementById('sports-count').textContent",
      equals: "swim,bike|2",
    },
  },
  {
    id: "choice-datalist-fill",
    category: "choice",
    source: { local: "choice/selects.html" },
    // datalist-backed input: page validates the value against its options
    actions: [{ do: "fill", selector: "#browser", value: "Firefox" }],
    assert: {
      expression: "document.getElementById('browser-echo').textContent + '|' + document.getElementById('browser-valid').textContent",
      equals: "Firefox|yes",
    },
  },

  // ------------------------- ARIA widgets (local) -------------------------
  {
    id: "choice-aria-dropdown-pick",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    // click-to-open popup listbox, then click an option (NOT a native select)
    actions: [
      { do: "click", selector: "#fruit-btn" },
      { do: "click", selector: "#fruit-opt-banana" },
    ],
    assert: {
      expression:
        "document.getElementById('fruit-btn').textContent + '|' + " +
        "document.getElementById('fruit-echo').textContent + '|' + " +
        "document.getElementById('fruit-btn').getAttribute('aria-expanded')",
      equals: "Banana|banana|false",
    },
  },
  {
    id: "choice-aria-dropdown-selected-state",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    actions: [
      { do: "click", selector: "#fruit-btn" },
      { do: "click", selector: "#fruit-opt-cherry" },
    ],
    assert: {
      expression:
        "document.getElementById('fruit-opt-cherry').getAttribute('aria-selected') + '|' + " +
        "Array.from(document.querySelectorAll('#fruit-list li')).filter(o => o.getAttribute('aria-selected') === 'true').map(o => o.dataset.value).join(',')",
      equals: "true|cherry",
    },
  },
  {
    id: "choice-aria-listbox-single",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    actions: [{ do: "click", selector: "#size-l" }],
    assert: {
      expression:
        "document.getElementById('size-echo').textContent + '|' + " +
        "Array.from(document.querySelectorAll('#size-list li')).filter(o => o.getAttribute('aria-selected') === 'true').map(o => o.dataset.value).join(',')",
      equals: "l|l",
    },
  },
  {
    id: "choice-aria-listbox-multi",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    // aria-multiselectable: two clicks select two independent options
    actions: [
      { do: "click", selector: "#tag-css" },
      { do: "click", selector: "#tag-js" },
    ],
    assert: {
      expression: "document.getElementById('tag-echo').textContent + '|' + document.getElementById('tag-count').textContent",
      equals: "css,js|2",
    },
  },
  {
    id: "choice-aria-combobox-filter-click",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    // typing fires input events that filter the listbox; click a survivor
    actions: [
      { do: "type", selector: "#lang-input", value: "ru" },
      { do: "click", selector: "#lang-opt-ruby" },
    ],
    assert: {
      expression:
        "document.getElementById('lang-input').value + '|' + " +
        "document.getElementById('lang-echo').textContent + '|' + " +
        "document.getElementById('lang-input').getAttribute('aria-expanded')",
      equals: "Ruby|Ruby|false",
    },
  },
  {
    id: "choice-aria-combobox-arrow-enter",
    category: "choice",
    source: { local: "choice/aria-widgets.html" },
    // pure keyboard: ArrowDown opens + highlights, ArrowDown again, Enter picks
    actions: [
      { do: "press", selector: "#lang-input", key: "ArrowDown" },
      { do: "press", selector: "#lang-input", key: "ArrowDown" },
      { do: "press", selector: "#lang-input", key: "Enter" },
    ],
    assert: {
      expression:
        "document.getElementById('lang-input').value + '|' + " +
        "document.getElementById('lang-echo').textContent + '|' + " +
        "document.getElementById('lang-input').getAttribute('aria-expanded')",
      equals: "Java|Java|false",
    },
  },

  // -------------------- switch + segmented control (local) --------------------
  {
    id: "choice-switch-click",
    category: "choice",
    source: { local: "choice/switch-seg.html" },
    actions: [{ do: "click", selector: "#wifi" }],
    assert: {
      expression:
        "document.getElementById('wifi').getAttribute('aria-checked') + '|' + " +
        "document.getElementById('wifi-echo').textContent + '|' + " +
        "document.getElementById('wifi-flips').textContent",
      equals: "true|on|1",
    },
  },
  {
    id: "choice-switch-space-key",
    category: "choice",
    source: { local: "choice/switch-seg.html" },
    // Space on a focused <button role=switch> must synthesize activation
    actions: [{ do: "press", selector: "#wifi", key: "Space" }],
    assert: {
      expression:
        "document.getElementById('wifi').getAttribute('aria-checked') + '|' + " +
        "document.getElementById('wifi-echo').textContent + '|' + " +
        "document.getElementById('wifi-flips').textContent",
      equals: "true|on|1",
    },
  },
  {
    id: "choice-segmented-pick",
    category: "choice",
    source: { local: "choice/switch-seg.html" },
    actions: [{ do: "click", selector: "#seg-month" }],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#period-seg button')).map(b => b.getAttribute('aria-pressed')).join(',') + '|' + " +
        "document.getElementById('period-echo').textContent + '|' + " +
        "document.getElementById('period-panel').textContent",
      equals: "false,true,false|month|Showing month view",
    },
  },
  {
    id: "choice-segmented-repick",
    category: "choice",
    source: { local: "choice/switch-seg.html" },
    // second click must move the active segment (exclusive aria-pressed)
    actions: [
      { do: "click", selector: "#seg-month" },
      { do: "click", selector: "#seg-year" },
    ],
    assert: {
      expression:
        "Array.from(document.querySelectorAll('#period-seg button')).map(b => b.getAttribute('aria-pressed')).join(',') + '|' + " +
        "document.getElementById('period-echo').textContent + '|' + " +
        "document.getElementById('period-panel').textContent",
      equals: "false,false,true|year|Showing year view",
    },
  },

  // --------------------------- real sites ---------------------------
  {
    id: "choice-real-internet-checkboxes",
    category: "choice",
    source: { url: "https://the-internet.herokuapp.com/checkboxes" },
    // checkbox 1 starts unchecked, checkbox 2 starts checked -> both end checked
    actions: [{ do: "check", selector: "#checkboxes input" }],
    assert: {
      expression: "Array.from(document.querySelectorAll('#checkboxes input')).filter(c => c.checked).length",
      equals: 2,
    },
  },
  {
    id: "choice-real-internet-dropdown",
    category: "choice",
    source: { url: "https://the-internet.herokuapp.com/dropdown" },
    actions: [{ do: "select", selector: "#dropdown", value: "1" }],
    assert: {
      expression:
        "document.getElementById('dropdown').value + '|' + " +
        "Array.from(document.getElementById('dropdown').options).filter(o => o.selected).map(o => o.textContent.trim()).join(',')",
      equals: "1|Option 1",
    },
  },
  {
    id: "choice-real-jqueryui-selectmenu",
    category: "choice",
    source: { url: "https://jqueryui.com/resources/demos/selectmenu/default.html" },
    // jQuery UI replaces the native select with a span[role=combobox] + menu;
    // picking from the custom menu must write back to the hidden <select>
    actions: [
      { do: "wait", ms: 500 },
      { do: "click", selector: "#speed-button" },
      { do: "wait", ms: 300 },
      { do: "click", selector: "#speed-menu li:nth-child(5)" },
    ],
    assert: {
      expression: "document.getElementById('speed').value",
      equals: "Faster",
    },
  },
];
