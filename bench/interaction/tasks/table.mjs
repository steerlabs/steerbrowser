// TABLE family: sortable headers, live filtering, row selection with
// select-all/indeterminate, pagination, and inline cell editing.
//
// Sort assertions always read the resulting ROW ORDER (and aria-sort), and the
// dataset carries numeric traps (5 / 7.5 / 40 / 100) so a lexicographic sort
// fails loudly. Two stable public demos add realism; their assertions are
// relational (is the column sorted?) so cosmetic data edits don't rot them.

const P = (file) => ({ local: `table/${file}` });

const NAMES = "[...document.querySelectorAll('.c-name')].map((td) => td.textContent).join(',')";
const PRICES = "[...document.querySelectorAll('.c-price')].map((td) => td.textContent).join(',')";
const QTYS = "[...document.querySelectorAll('.c-qty')].map((td) => td.textContent).join(',')";

export default [
  // ---------------- sorting ----------------
  {
    id: "table-sort-name-asc",
    category: "table",
    source: P("sortable.html"),
    actions: [{ do: "click", selector: "#th-name" }],
    assert: {
      expression: `${NAMES} + '|' + document.getElementById('th-name').getAttribute('aria-sort')`,
      equals: "anvil,cog,doohickey,flange,gizmo,sprocket,widget|ascending",
    },
  },
  {
    id: "table-sort-name-desc-second-click",
    category: "table",
    source: P("sortable.html"),
    actions: [
      { do: "click", selector: "#th-name" },
      { do: "click", selector: "#th-name" },
    ],
    assert: {
      expression: `${NAMES} + '|' + document.getElementById('th-name').getAttribute('aria-sort')`,
      equals: "widget,sprocket,gizmo,flange,doohickey,cog,anvil|descending",
    },
  },
  {
    // 5 < 7.5 < 18 < ... < 100: a string sort would put 100 before 40.
    id: "table-sort-price-numeric",
    category: "table",
    source: P("sortable.html"),
    actions: [{ do: "click", selector: "#th-price" }],
    assert: {
      expression: PRICES,
      equals: "5,7.5,18,33,40,62,100",
    },
  },
  {
    // Switching sort column must re-sort by the new key and clear the old
    // header's aria-sort.
    id: "table-sort-switch-column",
    category: "table",
    source: P("sortable.html"),
    actions: [
      { do: "click", selector: "#th-name" },
      { do: "click", selector: "#th-qty" },
    ],
    assert: {
      expression: `${QTYS} + '|' + (document.getElementById('th-name').getAttribute('aria-sort') || 'none')`,
      equals: "3,5,7,12,21,40,100|none",
    },
  },

  // ---------------- filtering ----------------
  {
    id: "table-filter-substring",
    category: "table",
    source: P("filter.html"),
    actions: [{ do: "fill", selector: "#filter", value: "ap" }],
    assert: {
      expression:
        "document.getElementById('count').textContent + '|' + [...document.querySelectorAll('#tbody tr:not([hidden]) td:first-child')].map((td) => td.textContent).join(',')",
      equals: "3|apple,apricot,grape",
    },
  },
  {
    id: "table-filter-case-insensitive",
    category: "table",
    source: P("filter.html"),
    actions: [{ do: "fill", selector: "#filter", value: "BAN" }],
    assert: {
      expression:
        "document.getElementById('count').textContent + '|' + [...document.querySelectorAll('#tbody tr:not([hidden]) td:first-child')].map((td) => td.textContent).join(',')",
      equals: "1|banana",
    },
  },
  {
    id: "table-filter-no-match-empty-state",
    category: "table",
    source: P("filter.html"),
    actions: [{ do: "fill", selector: "#filter", value: "zzz" }],
    assert: {
      expression:
        "document.getElementById('count').textContent + '|' + String(!document.getElementById('empty').hidden)",
      equals: "0|true",
    },
  },
  {
    id: "table-filter-clear-restores",
    category: "table",
    source: P("filter.html"),
    actions: [
      { do: "fill", selector: "#filter", value: "zzz" },
      { do: "fill", selector: "#filter", value: "" },
    ],
    assert: {
      expression: "document.getElementById('count').textContent",
      equals: "8",
    },
  },

  // ---------------- row selection ----------------
  {
    id: "table-select-two-rows",
    category: "table",
    source: P("select.html"),
    actions: [
      { do: "check", selector: "#r2" },
      { do: "check", selector: "#r5" },
    ],
    assert: {
      expression:
        "document.getElementById('sel-count').textContent + '|' + document.getElementById('sel-names').textContent",
      equals: "2 selected|Bob,Evan",
    },
  },
  {
    id: "table-select-then-uncheck",
    category: "table",
    source: P("select.html"),
    actions: [
      { do: "check", selector: "#r2" },
      { do: "check", selector: "#r3" },
      { do: "uncheck", selector: "#r2" },
    ],
    assert: {
      expression:
        "document.getElementById('sel-count').textContent + '|' + document.getElementById('sel-names').textContent",
      equals: "1 selected|Charlie",
    },
  },
  {
    id: "table-select-all-header",
    category: "table",
    source: P("select.html"),
    actions: [{ do: "check", selector: "#all" }],
    assert: {
      expression:
        "document.getElementById('sel-count').textContent + '|' + document.querySelectorAll('.row-cb:checked').length",
      equals: "6 selected|6",
    },
  },
  {
    // Unchecking one row after select-all must flip the header checkbox to
    // the indeterminate state.
    id: "table-select-all-indeterminate",
    category: "table",
    source: P("select.html"),
    actions: [
      { do: "check", selector: "#all" },
      { do: "uncheck", selector: "#r3" },
    ],
    assert: {
      expression:
        "document.getElementById('sel-count').textContent + '|' + document.getElementById('all').indeterminate",
      equals: "5 selected|true",
    },
  },

  // ---------------- pagination ----------------
  {
    id: "table-paginate-next",
    category: "table",
    source: P("paginate.html"),
    actions: [{ do: "click", selector: "#next" }],
    assert: {
      expression:
        "document.querySelector('.c-item').textContent + '|' + document.getElementById('page-label').textContent",
      equals: "Item 6|Page 2 of 5",
    },
  },
  {
    id: "table-paginate-last-partial-page",
    category: "table",
    source: P("paginate.html"),
    actions: [{ do: "click", selector: "#last" }],
    assert: {
      expression:
        "document.querySelectorAll('#tbody tr').length + '|' + document.getElementById('page-label').textContent + '|' + document.getElementById('next').disabled",
      equals: "3|Page 5 of 5|true",
    },
  },
  {
    id: "table-paginate-per-page-select",
    category: "table",
    source: P("paginate.html"),
    actions: [{ do: "select", selector: "#per-page", value: "10" }],
    assert: {
      expression:
        "document.querySelectorAll('#tbody tr').length + '|' + document.getElementById('page-label').textContent",
      equals: "10|Page 1 of 3",
    },
  },
  {
    id: "table-paginate-forward-then-back",
    category: "table",
    source: P("paginate.html"),
    actions: [
      { do: "click", selector: "#next" },
      { do: "click", selector: "#next" },
      { do: "click", selector: "#prev" },
    ],
    assert: {
      expression:
        "document.querySelector('.c-item').textContent + '|' + document.getElementById('page-label').textContent",
      equals: "Item 6|Page 2 of 5",
    },
  },

  // ---------------- inline cell editing ----------------
  {
    id: "table-edit-cell-dblclick",
    category: "table",
    source: P("editable.html"),
    actions: [
      { do: "doubleClick", selector: "#qty-2" },
      { do: "fill", selector: "#qty-2-input", value: "99" },
      { do: "press", selector: "#qty-2-input", key: "Enter" },
    ],
    assert: {
      expression:
        "document.getElementById('qty-2').textContent + '|' + document.getElementById('edit-status').textContent",
      equals: "99|saved:qty-2=99",
    },
  },
  {
    id: "table-edit-cell-escape-cancels",
    category: "table",
    source: P("editable.html"),
    actions: [
      { do: "doubleClick", selector: "#qty-3" },
      { do: "fill", selector: "#qty-3-input", value: "555" },
      { do: "press", selector: "#qty-3-input", key: "Escape" },
    ],
    assert: {
      expression:
        "document.getElementById('qty-3').textContent + '|' + document.getElementById('edit-status').textContent",
      equals: "7|cancelled",
    },
  },

  // ---------------- stable real sites ----------------
  {
    // W3Schools howto demo (second table has clickable headers): th click
    // sorts rows; assert the column IS sorted (relational, robust to data
    // edits).
    id: "table-real-w3schools-sort",
    category: "table",
    source: { url: "https://www.w3schools.com/howto/howto_js_sort_table.asp" },
    actions: [
      { do: "click", selector: "#nameClick" },
      { do: "wait", ms: 300 },
    ],
    assert: {
      expression:
        "(() => { const rows = [...document.querySelectorAll('#myTable2 tr')].slice(1).map((tr) => tr.cells[0].textContent.trim().toLowerCase()); return rows.length > 2 && rows.every((v, i) => i === 0 || rows[i - 1] <= v); })()",
      truthy: true,
    },
  },
  {
    // jQuery DataTables zero-config demo: click the Age header, column must
    // become non-decreasing (initial name-order is NOT age-sorted).
    id: "table-real-datatables-sort-age",
    category: "table",
    source: { url: "https://datatables.net/examples/basic_init/zero_configuration.html" },
    actions: [
      { do: "wait", ms: 1200 },
      { do: "click", selector: "#example thead th:nth-child(4)" },
      { do: "wait", ms: 500 },
    ],
    assert: {
      expression:
        "(() => { const ages = [...document.querySelectorAll('#example tbody tr td:nth-child(4)')].map((td) => Number(td.textContent)); return ages.length > 5 && ages.every((v, i) => i === 0 || ages[i - 1] <= v); })()",
      truthy: true,
    },
  },
];
