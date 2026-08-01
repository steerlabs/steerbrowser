// Seed tasks proving the harness end-to-end across a few component types.
// Real families live in the other task files authored per ../SPEC.md.

export default [
  {
    id: "seed-text-input",
    category: "seed",
    source: { local: "seed/components.html" },
    actions: [{ do: "fill", selector: "#name", value: "Ada" }],
    assert: { expression: "document.getElementById('name-echo').textContent", equals: "Hello Ada" },
  },
  {
    id: "seed-button-click",
    category: "seed",
    source: { local: "seed/components.html" },
    actions: [
      { do: "click", selector: "#inc" },
      { do: "click", selector: "#inc" },
      { do: "click", selector: "#inc" },
    ],
    assert: { expression: "document.getElementById('count').textContent", equals: "3" },
  },
  {
    id: "seed-checkbox",
    category: "seed",
    source: { local: "seed/components.html" },
    actions: [{ do: "check", selector: "#agree" }],
    assert: { expression: "document.getElementById('agree-state').textContent", equals: "yes" },
  },
  {
    id: "seed-select",
    category: "seed",
    source: { local: "seed/components.html" },
    actions: [{ do: "select", selector: "#country", value: "ca" }],
    assert: { expression: "document.getElementById('country-echo').textContent", equals: "ca" },
  },
  {
    id: "seed-range-arrows",
    category: "seed",
    source: { local: "seed/components.html" },
    // Slider via keyboard: focus the thumb, arrow up 5 steps -> value 5.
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
];
