// DATETIME family: native date/time/month/week/datetime-local inputs, number
// spinners with min/max clamping, and a custom calendar widget.
//
// Native temporal inputs are filled with their normalized wire format
// (yyyy-mm-dd, hh:mm, yyyy-Www, ...) — locale-independent by spec. The custom
// calendar renders a FIXED month (June 2031, min 2031-06-10) so every
// assertion is independent of the machine's clock.

const P = (file) => ({ local: `datetime/${file}` });

export default [
  // ---------------- native temporal inputs ----------------
  {
    id: "datetime-date-fill",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#date", value: "2031-07-22" }],
    assert: {
      expression:
        "document.getElementById('date-echo').textContent + '|' + document.getElementById('date-iso').textContent",
      equals: "2031-07-22|2031-07-22",
    },
  },
  {
    id: "datetime-date-clear",
    category: "datetime",
    source: P("native.html"),
    actions: [
      { do: "fill", selector: "#date", value: "2031-07-22" },
      { do: "fill", selector: "#date", value: "" },
    ],
    assert: {
      expression:
        "document.getElementById('date').value + '|' + document.getElementById('date-echo').textContent",
      equals: "|empty",
    },
  },
  {
    // min/max constraint validation must fire (2031-only field).
    id: "datetime-date-out-of-range",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#appt", value: "2032-05-05" }],
    assert: {
      expression: "document.getElementById('appt-state').textContent",
      equals: "out-of-range",
    },
  },
  {
    id: "datetime-date-in-range",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#appt", value: "2031-06-15" }],
    assert: {
      expression: "document.getElementById('appt-state').textContent",
      equals: "ok:2031-06-15",
    },
  },
  {
    // valueAsNumber must be ms-since-midnight (09:30 -> 570 minutes).
    id: "datetime-time-fill",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#time", value: "09:30" }],
    assert: {
      expression:
        "document.getElementById('time-echo').textContent + '|' + document.getElementById('time-mins').textContent",
      equals: "09:30|570",
    },
  },
  {
    id: "datetime-time-with-seconds",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#time-s", value: "23:59:07" }],
    assert: {
      expression:
        "document.getElementById('time-s').value + '|' + document.getElementById('time-s-echo').textContent",
      equals: "23:59:07|23:59:07",
    },
  },
  {
    id: "datetime-month-fill",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#month", value: "2030-12" }],
    assert: {
      expression: "document.getElementById('month-echo').textContent",
      equals: "2030-12",
    },
  },
  {
    id: "datetime-week-fill",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#week", value: "2030-W05" }],
    assert: {
      expression: "document.getElementById('week-echo').textContent",
      equals: "2030-W05",
    },
  },
  {
    id: "datetime-datetime-local-fill",
    category: "datetime",
    source: P("native.html"),
    actions: [{ do: "fill", selector: "#dtl", value: "2029-02-28T18:30" }],
    assert: {
      expression:
        "document.getElementById('dtl').value + '|' + document.getElementById('dtl-echo').textContent",
      equals: "2029-02-28T18:30|2029-02-28T18:30",
    },
  },

  // ---------------- number spinners ----------------
  {
    // step=2 from 4: four ArrowUps must clamp at max=10 (4→6→8→10→10).
    id: "datetime-number-arrowup-clamps-max",
    category: "datetime",
    source: P("spinner.html"),
    actions: [
      { do: "focus", selector: "#qty" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
    ],
    assert: {
      expression:
        "document.getElementById('qty').value + '|' + document.getElementById('qty-echo').textContent",
      equals: "10|10",
    },
  },
  {
    id: "datetime-number-arrowdown-clamps-min",
    category: "datetime",
    source: P("spinner.html"),
    actions: [
      { do: "focus", selector: "#qty" },
      { do: "press", selector: "#qty", key: "ArrowDown" },
      { do: "press", selector: "#qty", key: "ArrowDown" },
      { do: "press", selector: "#qty", key: "ArrowDown" },
      { do: "press", selector: "#qty", key: "ArrowDown" },
    ],
    assert: {
      expression:
        "document.getElementById('qty').value + '|' + document.getElementById('qty-echo').textContent",
      equals: "0|0",
    },
  },
  {
    // Custom +/- buttons drive stepUp/stepDown with a fractional step.
    id: "datetime-number-custom-buttons",
    category: "datetime",
    source: P("spinner.html"),
    actions: [
      { do: "click", selector: "#plus" },
      { do: "click", selector: "#plus" },
      { do: "click", selector: "#plus" },
      { do: "click", selector: "#minus" },
    ],
    assert: {
      expression:
        "document.getElementById('price').value + '|' + document.getElementById('price-echo').textContent",
      equals: "6|6",
    },
  },
  {
    id: "datetime-number-fill-out-of-range",
    category: "datetime",
    source: P("spinner.html"),
    actions: [{ do: "fill", selector: "#grams", value: "999" }],
    assert: {
      expression: "document.getElementById('grams-state').textContent",
      equals: "too-high",
    },
  },

  // ---------------- custom calendar widget ----------------
  {
    id: "datetime-calendar-click-day",
    category: "datetime",
    source: P("calendar.html"),
    actions: [{ do: "click", selector: "#day-15" }],
    assert: {
      expression:
        "document.getElementById('picked').textContent + '|' + document.getElementById('day-15').getAttribute('aria-selected')",
      equals: "2031-06-15|true",
    },
  },
  {
    id: "datetime-calendar-next-month-pick",
    category: "datetime",
    source: P("calendar.html"),
    actions: [
      { do: "click", selector: "#cal-next" },
      { do: "click", selector: "#cal-next" },
      { do: "click", selector: "#day-3" },
    ],
    assert: {
      expression:
        "document.getElementById('cal-title').textContent + '|' + document.getElementById('picked').textContent",
      equals: "August 2031|2031-08-03",
    },
  },
  {
    // Days before the min date render disabled; picking a valid day works.
    id: "datetime-calendar-min-date-disabled",
    category: "datetime",
    source: P("calendar.html"),
    actions: [{ do: "click", selector: "#day-20" }],
    assert: {
      expression:
        "document.getElementById('day-5').disabled + '|' + document.getElementById('picked').textContent",
      equals: "true|2031-06-20",
    },
  },
  {
    // Roving focus: ArrowRight moves day focus, Enter activates the button.
    id: "datetime-calendar-keyboard-nav",
    category: "datetime",
    source: P("calendar.html"),
    actions: [
      { do: "press", selector: "#day-10", key: "ArrowRight" },
      { do: "press", selector: "#day-11", key: "Enter" },
    ],
    assert: {
      expression:
        "document.getElementById('picked').textContent + '|' + document.getElementById('day-11').getAttribute('aria-selected')",
      equals: "2031-06-11|true",
    },
  },
];
