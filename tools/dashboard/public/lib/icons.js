// Hand-drawn inline SVG icons — consistent 1.5px stroke, 24px grid.

const SHIELD = `<path d="M12 3.5l6.5 2.6v5.2c0 4.1-2.7 6.9-6.5 8.4-3.8-1.5-6.5-4.3-6.5-8.4V6.1z"/>`;

const PATHS = {
  power: `<path d="M12 3.5v8"/><path d="M6.2 6.8a8 8 0 1 0 11.6 0"/>`,
  plus: `<path d="M12 5v14"/><path d="M5 12h14"/>`,
  x: `<path d="M6 6l12 12"/><path d="M18 6L6 18"/>`,
  clock: `<circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3.2 1.9"/>`,
  gauge: `<path d="M4.5 13.5a7.5 7.5 0 1 1 15 0"/><path d="M12 13.5l3.4-3.4"/><circle cx="12" cy="13.5" r="1.1" fill="currentColor" stroke="none"/>`,
  arrow: `<path d="M4.5 12h14"/><path d="M13 6.5l5.5 5.5-5.5 5.5"/>`,
  shield: SHIELD,
  shieldAlert: `${SHIELD}<path d="M12 8.5v3.6"/><path d="M12 15.2v.01"/>`,
  shieldCheck: `${SHIELD}<path d="M9.2 12.2l2 2 3.8-3.8"/>`,
  swap: `<path d="M7.5 3.5L4 7l3.5 3.5"/><path d="M4 7h12.5"/><path d="M16.5 20.5L20 17l-3.5-3.5"/><path d="M20 17H7.5"/>`,
  play: `<path d="M8.5 5.5v13l10-6.5z"/>`,
  stop: `<rect x="6.75" y="6.75" width="10.5" height="10.5" rx="1.5"/>`,
  copy: `<rect x="9.25" y="9.25" width="10.5" height="10.5" rx="2"/><path d="M5.5 14.75h-.75A1.75 1.75 0 0 1 3 13V4.75A1.75 1.75 0 0 1 4.75 3H13a1.75 1.75 0 0 1 1.75 1.75v.75"/>`,
  check: `<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  external: `<path d="M13.5 4.5h6v6"/><path d="M19.5 4.5L11 13"/><path d="M17 13.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8.5A1.5 1.5 0 0 1 6 7h4.5"/>`,
  camera: `<rect x="3.5" y="7.25" width="17" height="12" rx="2"/><path d="M9 7.25L10.3 5h3.4L15 7.25"/><circle cx="12" cy="13" r="3.25"/>`,
  trash: `<path d="M4.5 7h15"/><path d="M9.75 7V5.25A1.25 1.25 0 0 1 11 4h2a1.25 1.25 0 0 1 1.25 1.25V7"/><path d="M7 7l.7 12h8.6L17 7"/>`,
  refresh: `<path d="M20.5 4.5V10H15"/><path d="M19.9 14.3A8 8 0 1 1 18 6.2l2.5 2.3"/>`,
  chevronL: `<path d="M14.5 6l-6 6 6 6"/>`,
  chevronR: `<path d="M9.5 6l6 6-6 6"/>`,
  pulse: `<path d="M3 12.5h3.5l2.3-6 4.4 11 2.3-5h5.5"/>`,
  warn: `<path d="M12 4.5L2.9 19h18.2z"/><path d="M12 10v4"/><path d="M12 16.8v.01"/>`,
  dot: `<circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>`,
  terminal: `<path d="M5 7.5l4.5 4.5L5 16.5"/><path d="M12.5 16.5H19"/>`,
  follow: `<path d="M12 4.5v11.5"/><path d="M7 11.5l5 5 5-5"/><path d="M5.5 20h13"/>`,
};

export function icon(name) {
  const body = PATHS[name] || PATHS.dot;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

// Fills every <span class="ic" data-icon="name"> placeholder in the static HTML.
export function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll("[data-icon]")) {
    node.innerHTML = icon(node.dataset.icon);
  }
}
