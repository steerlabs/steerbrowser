// Continuous / range control tasks — native range, custom ARIA sliders,
// steppers, star ratings, and temporal/color inputs. Multiple interaction
// methods per control so we learn which paths steer supports.
//
// Note: chromium's drag path in the harness calls loc() before dragTo, so
// drag actions include a redundant `selector` (same as `from`) to satisfy it.

export default [
  // -------- native <input type=range>: keyboard --------
  {
    id: "range-native-arrow-right",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [
      { do: "focus", selector: "#vol" },
      { do: "press", selector: "#vol", key: "ArrowRight" },
      { do: "press", selector: "#vol", key: "ArrowRight" },
      { do: "press", selector: "#vol", key: "ArrowRight" },
      { do: "press", selector: "#vol", key: "ArrowRight" },
      { do: "press", selector: "#vol", key: "ArrowRight" },
    ],
    assert: { expression: "Number(document.getElementById('vol').value)", gte: 5 },
  },
  {
    id: "range-native-end-key",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [
      { do: "focus", selector: "#vol" },
      { do: "press", selector: "#vol", key: "End" },
    ],
    assert: { expression: "Number(document.getElementById('vol').value)", equals: 100 },
  },
  {
    id: "range-native-home-key",
    category: "range",
    source: { local: "range/native-range.html" },
    // fill first so a no-op Home cannot falsely pass at the default 0
    actions: [
      { do: "fill", selector: "#vol", value: "50" },
      { do: "focus", selector: "#vol" },
      { do: "press", selector: "#vol", key: "Home" },
    ],
    assert: { expression: "Number(document.getElementById('vol').value)", equals: 0 },
  },
  // -------- native range: fill --------
  {
    id: "range-native-fill",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [{ do: "fill", selector: "#vol", value: "67" }],
    assert: { expression: "Number(document.getElementById('vol').value)", equals: 67 },
  },
  {
    id: "range-native-fill-echo",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [{ do: "fill", selector: "#vol", value: "42" }],
    assert: {
      expression: "document.getElementById('vol-echo').textContent.trim()",
      equals: "42",
    },
  },

  // -------- native range: click track --------
  {
    id: "range-native-click-track-center",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [{ do: "click", selector: "#vol" }],
    assert: {
      expression: "Number(document.getElementById('vol').value)",
      gte: 40,
    },
  },

  // -------- native range: drag to marker --------
  {
    id: "range-native-drag-to-end",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [{ do: "drag", selector: "#vol", from: "#vol", to: "#marker-100" }],
    assert: {
      expression: "Number(document.getElementById('vol').value)",
      gte: 90,
    },
  },
  {
    id: "range-native-drag-to-75",
    category: "range",
    source: { local: "range/native-range.html" },
    actions: [{ do: "drag", selector: "#vol", from: "#vol", to: "#marker-75" }],
    assert: {
      expression: "Number(document.getElementById('vol').value)",
      gte: 60,
    },
  },

  // -------- stepped native range --------
  {
    id: "range-stepped-arrow",
    category: "range",
    source: { local: "range/stepped-range.html" },
    actions: [
      { do: "focus", selector: "#temp" },
      { do: "press", selector: "#temp", key: "ArrowRight" },
      { do: "press", selector: "#temp", key: "ArrowRight" },
    ],
    // step=5, start=20 → 30
    assert: { expression: "Number(document.getElementById('temp').value)", equals: 30 },
  },
  {
    id: "range-stepped-fill",
    category: "range",
    source: { local: "range/stepped-range.html" },
    actions: [{ do: "fill", selector: "#temp", value: "55" }],
    assert: {
      expression: "Number(document.getElementById('temp').value)",
      gte: 50,
    },
  },
  {
    id: "range-stepped-end",
    category: "range",
    source: { local: "range/stepped-range.html" },
    actions: [
      { do: "focus", selector: "#temp" },
      { do: "press", selector: "#temp", key: "End" },
    ],
    assert: { expression: "Number(document.getElementById('temp').value)", equals: 100 },
  },

  // -------- custom div role=slider --------
  {
    id: "range-custom-arrow-keys",
    category: "range",
    source: { local: "range/custom-slider.html" },
    actions: [
      { do: "focus", selector: "#slider" },
      { do: "press", selector: "#slider", key: "ArrowRight" },
      { do: "press", selector: "#slider", key: "ArrowRight" },
      { do: "press", selector: "#slider", key: "ArrowRight" },
      { do: "press", selector: "#slider", key: "ArrowRight" },
      { do: "press", selector: "#slider", key: "ArrowRight" },
    ],
    assert: {
      expression: "Number(document.getElementById('slider').getAttribute('aria-valuenow'))",
      gte: 5,
    },
  },
  {
    id: "range-custom-end-key",
    category: "range",
    source: { local: "range/custom-slider.html" },
    actions: [
      { do: "focus", selector: "#slider" },
      { do: "press", selector: "#slider", key: "End" },
    ],
    assert: {
      expression: "Number(document.getElementById('slider').getAttribute('aria-valuenow'))",
      equals: 100,
    },
  },
  {
    id: "range-custom-click-rail",
    category: "range",
    source: { local: "range/custom-slider.html" },
    actions: [{ do: "click", selector: "#rail-hit-80" }],
    assert: {
      expression: "Number(document.getElementById('slider').getAttribute('aria-valuenow'))",
      gte: 70,
    },
  },
  {
    id: "range-custom-drag-thumb",
    category: "range",
    source: { local: "range/custom-slider.html" },
    actions: [{ do: "drag", selector: "#thumb", from: "#thumb", to: "#drop-80" }],
    assert: {
      expression: "Number(document.getElementById('slider').getAttribute('aria-valuenow'))",
      gte: 70,
    },
  },
  // -------- dual-handle ARIA range --------
  {
    id: "range-dual-min-arrow",
    category: "range",
    source: { local: "range/dual-handle.html" },
    actions: [
      { do: "focus", selector: "#min-thumb" },
      { do: "press", selector: "#min-thumb", key: "ArrowLeft" },
      { do: "press", selector: "#min-thumb", key: "ArrowLeft" },
      { do: "press", selector: "#min-thumb", key: "ArrowLeft" },
      { do: "press", selector: "#min-thumb", key: "ArrowLeft" },
      { do: "press", selector: "#min-thumb", key: "ArrowLeft" },
    ],
    assert: {
      expression: "Number(document.getElementById('min-thumb').getAttribute('aria-valuenow'))",
      equals: 15,
    },
  },
  {
    id: "range-dual-max-arrow",
    category: "range",
    source: { local: "range/dual-handle.html" },
    actions: [
      { do: "focus", selector: "#max-thumb" },
      { do: "press", selector: "#max-thumb", key: "ArrowRight" },
      { do: "press", selector: "#max-thumb", key: "ArrowRight" },
      { do: "press", selector: "#max-thumb", key: "ArrowRight" },
      { do: "press", selector: "#max-thumb", key: "ArrowRight" },
      { do: "press", selector: "#max-thumb", key: "ArrowRight" },
    ],
    assert: {
      expression: "Number(document.getElementById('max-thumb').getAttribute('aria-valuenow'))",
      equals: 85,
    },
  },
  {
    id: "range-dual-drag-min",
    category: "range",
    source: { local: "range/dual-handle.html" },
    actions: [{ do: "drag", selector: "#min-thumb", from: "#min-thumb", to: "#drop-min-10" }],
    assert: {
      expression: "Number(document.getElementById('min-echo').textContent)",
      lte: 15,
    },
  },
  {
    id: "range-dual-drag-max",
    category: "range",
    source: { local: "range/dual-handle.html" },
    actions: [{ do: "drag", selector: "#max-thumb", from: "#max-thumb", to: "#drop-max-90" }],
    assert: {
      expression: "Number(document.getElementById('max-echo').textContent)",
      gte: 85,
    },
  },
  {
    id: "range-dual-span-keys",
    category: "range",
    source: { local: "range/dual-handle.html" },
    actions: [
      { do: "focus", selector: "#min-thumb" },
      { do: "press", selector: "#min-thumb", key: "Home" },
      { do: "focus", selector: "#max-thumb" },
      { do: "press", selector: "#max-thumb", key: "End" },
    ],
    assert: {
      expression: "document.getElementById('span-echo').textContent.trim()",
      equals: "0-100",
    },
  },

  // -------- number stepper --------
  {
    id: "range-stepper-click-plus",
    category: "range",
    source: { local: "range/stepper.html" },
    actions: [
      { do: "click", selector: "#inc" },
      { do: "click", selector: "#inc" },
      { do: "click", selector: "#inc" },
    ],
    assert: { expression: "Number(document.getElementById('qty').value)", equals: 6 },
  },
  {
    id: "range-stepper-click-minus",
    category: "range",
    source: { local: "range/stepper.html" },
    actions: [
      { do: "click", selector: "#dec" },
      { do: "click", selector: "#dec" },
    ],
    assert: {
      expression: "document.getElementById('qty-echo').textContent.trim()",
      equals: "1",
    },
  },
  {
    id: "range-stepper-arrow-up",
    category: "range",
    source: { local: "range/stepper.html" },
    actions: [
      { do: "focus", selector: "#qty" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
      { do: "press", selector: "#qty", key: "ArrowUp" },
    ],
    assert: { expression: "Number(document.getElementById('qty').value)", equals: 5 },
  },
  {
    id: "range-stepper-fill",
    category: "range",
    source: { local: "range/stepper.html" },
    actions: [{ do: "fill", selector: "#qty", value: "12" }],
    assert: {
      expression: "document.getElementById('qty-echo').textContent.trim()",
      equals: "12",
    },
  },

  // -------- star rating --------
  {
    id: "range-stars-click-4",
    category: "range",
    source: { local: "range/stars.html" },
    actions: [{ do: "click", selector: '.star[data-n="4"]' }],
    assert: {
      expression: "document.getElementById('rating-echo').textContent.trim()",
      equals: "4",
    },
  },
  // -------- color / date / time / month / week --------
  {
    id: "range-color-fill",
    category: "range",
    source: { local: "range/color-date.html" },
    actions: [{ do: "fill", selector: "#swatch", value: "#ff5500" }],
    assert: {
      expression: "document.getElementById('color-echo').textContent.trim().toLowerCase()",
      equals: "#ff5500",
    },
  },
  {
    id: "range-date-fill",
    category: "range",
    source: { local: "range/color-date.html" },
    actions: [{ do: "fill", selector: "#day", value: "2024-06-15" }],
    assert: {
      expression: "document.getElementById('date-echo').textContent.trim()",
      equals: "2024-06-15",
    },
  },
  {
    id: "range-time-fill",
    category: "range",
    source: { local: "range/color-date.html" },
    actions: [{ do: "fill", selector: "#clock", value: "14:30" }],
    assert: {
      expression: "document.getElementById('time-echo').textContent.trim()",
      equals: "14:30",
    },
  },
  {
    id: "range-month-fill",
    category: "range",
    source: { local: "range/color-date.html" },
    actions: [{ do: "fill", selector: "#ym", value: "2025-03" }],
    assert: {
      expression: "document.getElementById('month-echo').textContent.trim()",
      equals: "2025-03",
    },
  },
  {
    id: "range-week-fill",
    category: "range",
    source: { local: "range/color-date.html" },
    actions: [{ do: "fill", selector: "#wk", value: "2024-W20" }],
    assert: {
      expression: "document.getElementById('week-echo').textContent.trim()",
      equals: "2024-W20",
    },
  },

  // -------- stable real sites --------
  {
    id: "range-heroku-horizontal-keys",
    category: "range",
    source: { url: "https://the-internet.herokuapp.com/horizontal_slider" },
    actions: [
      { do: "focus", selector: 'input[type="range"]' },
      { do: "press", selector: 'input[type="range"]', key: "ArrowRight" },
      { do: "press", selector: 'input[type="range"]', key: "ArrowRight" },
      { do: "press", selector: 'input[type="range"]', key: "ArrowRight" },
      { do: "press", selector: 'input[type="range"]', key: "ArrowRight" },
    ],
    assert: {
      expression: "Number(document.getElementById('range').textContent)",
      gte: 2,
    },
  },
  {
    id: "range-heroku-horizontal-click",
    category: "range",
    source: { url: "https://the-internet.herokuapp.com/horizontal_slider" },
    actions: [{ do: "click", selector: 'input[type="range"]' }],
    assert: {
      expression: "Number(document.getElementById('range').textContent)",
      gte: 1,
    },
  },
  {
    id: "range-jqueryui-slider-keys",
    category: "range",
    source: { url: "https://jqueryui.com/resources/demos/slider/default.html" },
    actions: [
      { do: "click", selector: "#slider .ui-slider-handle" },
      { do: "press", selector: "#slider .ui-slider-handle", key: "ArrowRight" },
      { do: "press", selector: "#slider .ui-slider-handle", key: "ArrowRight" },
      { do: "press", selector: "#slider .ui-slider-handle", key: "ArrowRight" },
      { do: "press", selector: "#slider .ui-slider-handle", key: "ArrowRight" },
      { do: "press", selector: "#slider .ui-slider-handle", key: "ArrowRight" },
      { do: "wait", ms: 200 },
    ],
    assert: {
      expression:
        "window.jQuery ? Number(jQuery('#slider').slider('value')) : Number(document.querySelector('#slider .ui-slider-handle')?.getAttribute('aria-valuenow') || 0)",
      gte: 5,
    },
  },
];
