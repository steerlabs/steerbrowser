// Disclosure & navigation UI interaction tasks.
// Local pages under pages/disclosure/* plus a few stable public demos.

export default [
  // ---- Tabs ----
  {
    id: "disclosure-tabs-select-settings",
    category: "disclosure",
    source: { local: "disclosure/tabs.html" },
    actions: [{ do: "click", selector: "#tab-settings" }],
    assert: {
      expression: `(() => {
        const tab = document.getElementById('tab-settings');
        const panel = document.getElementById('panel-settings');
        const overview = document.getElementById('panel-overview');
        return tab.getAttribute('aria-selected') === 'true'
          && !panel.hidden
          && panel.classList.contains('active')
          && overview.hidden === true
          && document.getElementById('settings-text').textContent.includes('Settings');
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-tabs-select-billing",
    category: "disclosure",
    source: { local: "disclosure/tabs.html" },
    actions: [{ do: "click", selector: "#tab-billing" }],
    assert: {
      expression: `document.getElementById('tab-billing').getAttribute('aria-selected') === 'true' && document.getElementById('panel-billing').hidden === false && document.getElementById('tab-overview').getAttribute('aria-selected') === 'false'`,
      equals: true,
    },
  },
  {
    id: "disclosure-tabs-switch-back",
    category: "disclosure",
    source: { local: "disclosure/tabs.html" },
    actions: [
      { do: "click", selector: "#tab-settings" },
      { do: "click", selector: "#tab-overview" },
    ],
    assert: {
      expression: `document.getElementById('tab-overview').getAttribute('aria-selected') === 'true' && document.getElementById('panel-overview').classList.contains('active') && document.getElementById('panel-settings').hidden === true`,
      equals: true,
    },
  },

  // ---- Accordion ----
  {
    id: "disclosure-accordion-expand",
    category: "disclosure",
    source: { local: "disclosure/accordion.html" },
    actions: [{ do: "click", selector: "#acc-q1" }],
    assert: {
      expression: `(() => {
        const btn = document.getElementById('acc-q1');
        const panel = document.getElementById('acc-a1');
        const visible = !panel.hidden && panel.classList.contains('open')
          && getComputedStyle(panel).display !== 'none';
        return btn.getAttribute('aria-expanded') === 'true' && visible
          && document.getElementById('acc-a1-text').textContent.includes('Steer');
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-accordion-collapse",
    category: "disclosure",
    source: { local: "disclosure/accordion.html" },
    actions: [
      { do: "click", selector: "#acc-q2" },
      { do: "click", selector: "#acc-q2" },
    ],
    assert: {
      expression: `document.getElementById('acc-q2').getAttribute('aria-expanded') === 'false' && document.getElementById('acc-a2').hidden === true`,
      equals: true,
    },
  },
  {
    id: "disclosure-accordion-multi-open",
    category: "disclosure",
    source: { local: "disclosure/accordion.html" },
    actions: [
      { do: "click", selector: "#acc-q1" },
      { do: "click", selector: "#acc-q3" },
    ],
    assert: {
      expression: `document.getElementById('acc-q1').getAttribute('aria-expanded') === 'true' && document.getElementById('acc-q3').getAttribute('aria-expanded') === 'true' && !document.getElementById('acc-a1').hidden && !document.getElementById('acc-a3').hidden`,
      equals: true,
    },
  },

  // ---- Native details/summary ----
  {
    id: "disclosure-details-open",
    category: "disclosure",
    source: { local: "disclosure/details.html" },
    actions: [{ do: "click", selector: "#license-summary" }],
    assert: {
      expression: `document.getElementById('license-details').open === true && document.getElementById('license-details').dataset.open === 'true' && document.getElementById('license-body').textContent.includes('MIT')`,
      equals: true,
    },
  },
  {
    id: "disclosure-details-close-via-click",
    category: "disclosure",
    source: { local: "disclosure/details.html" },
    // Open via DOM (native <details> open attr), then close by clicking summary.
    actions: [
      { do: "eval", expression: `document.getElementById('privacy-details').open = true; document.getElementById('privacy-details').dataset.open = 'true'` },
      { do: "click", selector: "#privacy-summary" },
    ],
    assert: {
      expression: `document.getElementById('privacy-details').open === false`,
      equals: true,
    },
  },

  // ---- Modal ----
  {
    id: "disclosure-modal-open",
    category: "disclosure",
    source: { local: "disclosure/modal.html" },
    actions: [{ do: "click", selector: "#open-modal" }],
    assert: {
      expression: `(() => {
        const d = document.getElementById('dialog');
        const vis = !d.hidden && d.getAttribute('role') === 'dialog'
          && document.getElementById('backdrop').classList.contains('open');
        return vis && document.getElementById('status').textContent === 'open';
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-modal-close-x",
    category: "disclosure",
    source: { local: "disclosure/modal.html" },
    actions: [
      { do: "click", selector: "#open-modal" },
      { do: "click", selector: "#close-x" },
    ],
    assert: {
      expression: `document.getElementById('dialog').hidden === true && document.getElementById('status').textContent === 'closed' && !document.getElementById('backdrop').classList.contains('open')`,
      equals: true,
    },
  },
  {
    id: "disclosure-modal-close-escape",
    category: "disclosure",
    source: { local: "disclosure/modal.html" },
    actions: [
      { do: "click", selector: "#open-modal" },
      { do: "wait", ms: 100 },
      { do: "press", selector: "body", key: "Escape" },
    ],
    assert: {
      expression: `document.getElementById('dialog').hidden === true && document.getElementById('status').textContent === 'closed'`,
      equals: true,
    },
  },
  {
    id: "disclosure-modal-close-backdrop",
    category: "disclosure",
    source: { local: "disclosure/modal.html" },
    actions: [
      { do: "click", selector: "#open-modal" },
      { do: "wait", ms: 100 },
      // Click the backdrop itself (not the dialog child).
      { do: "eval", expression: `document.getElementById('backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true }))` },
    ],
    assert: {
      expression: `document.getElementById('dialog').hidden === true && document.getElementById('status').textContent === 'closed'`,
      equals: true,
    },
  },
  {
    id: "disclosure-modal-confirm-ok",
    category: "disclosure",
    source: { local: "disclosure/modal.html" },
    actions: [
      { do: "click", selector: "#open-confirm" },
      { do: "click", selector: "#confirm-ok" },
    ],
    assert: {
      expression: `document.getElementById('item-row').textContent.includes('deleted') && document.getElementById('status').textContent === 'deleted' && document.getElementById('confirm-dialog').hidden === true`,
      equals: true,
    },
  },

  // ---- Dropdown / nested menu ----
  {
    id: "disclosure-menu-open-item",
    category: "disclosure",
    source: { local: "disclosure/menu.html" },
    actions: [
      { do: "click", selector: "#menu-btn" },
      { do: "click", selector: "#mi-copy" },
    ],
    assert: {
      expression: `document.getElementById('result').textContent.trim() === 'Copy' && document.getElementById('menu-btn').getAttribute('aria-expanded') === 'false'`,
      equals: true,
    },
  },
  {
    id: "disclosure-menu-nested-email",
    category: "disclosure",
    source: { local: "disclosure/menu.html" },
    actions: [
      { do: "click", selector: "#menu-btn" },
      { do: "hover", selector: "#mi-share" },
      { do: "wait", ms: 150 },
      { do: "click", selector: "#mi-email" },
    ],
    assert: {
      expression: `document.getElementById('result').textContent.trim() === 'Email'`,
      equals: true,
    },
  },
  {
    id: "disclosure-menu-nested-click-reveal",
    category: "disclosure",
    source: { local: "disclosure/menu.html" },
    actions: [
      { do: "click", selector: "#menu-btn" },
      { do: "click", selector: "#mi-share" },
      { do: "click", selector: "#mi-twitter" },
    ],
    assert: {
      expression: `document.getElementById('result').textContent.trim() === 'Twitter'`,
      equals: true,
    },
  },

  // ---- Tooltip / popover ----
  {
    id: "disclosure-tooltip-hover",
    category: "disclosure",
    source: { local: "disclosure/tooltip.html" },
    actions: [
      { do: "hover", selector: "#tip-trigger" },
      { do: "wait", ms: 150 },
    ],
    assert: {
      expression: `(() => {
        const tip = document.getElementById('tooltip');
        const visible = tip.classList.contains('visible')
          && getComputedStyle(tip).display !== 'none';
        return visible && document.getElementById('tip-state').textContent === 'tooltip=visible'
          && document.getElementById('tip-trigger').getAttribute('aria-describedby') === 'tooltip';
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-popover-toggle",
    category: "disclosure",
    source: { local: "disclosure/tooltip.html" },
    actions: [{ do: "click", selector: "#pop-trigger" }],
    assert: {
      expression: `document.getElementById('pop-trigger').getAttribute('aria-expanded') === 'true' && document.getElementById('popover').classList.contains('open') && document.getElementById('pop-body').textContent.includes('Popover')`,
      equals: true,
    },
  },

  // ---- Carousel ----
  {
    id: "disclosure-carousel-next",
    category: "disclosure",
    source: { local: "disclosure/carousel.html" },
    actions: [{ do: "click", selector: "#next" }],
    assert: {
      expression: `document.getElementById('slide-index').textContent === '1' && document.querySelector('.slide[data-index="1"]').getAttribute('aria-hidden') === 'false' && document.getElementById('dot-1').classList.contains('active')`,
      equals: true,
    },
  },
  {
    id: "disclosure-carousel-prev",
    category: "disclosure",
    source: { local: "disclosure/carousel.html" },
    actions: [
      { do: "click", selector: "#next" },
      { do: "click", selector: "#next" },
      { do: "click", selector: "#prev" },
    ],
    assert: {
      expression: `document.getElementById('slide-index').textContent === '1'`,
      equals: true,
    },
  },
  {
    id: "disclosure-carousel-dot",
    category: "disclosure",
    source: { local: "disclosure/carousel.html" },
    actions: [{ do: "click", selector: "#dot-2" }],
    assert: {
      expression: `document.getElementById('slide-index').textContent === '2' && document.getElementById('dot-2').classList.contains('active') && document.querySelector('.slide[data-index="2"]').getAttribute('aria-hidden') === 'false'`,
      equals: true,
    },
  },

  // ---- Pagination ----
  {
    id: "disclosure-pagination-page2",
    category: "disclosure",
    source: { local: "disclosure/pagination.html" },
    actions: [{ do: "click", selector: "#page-2" }],
    assert: {
      expression: `(() => {
        const items = [...document.querySelectorAll('#items li')].map((li) => li.textContent);
        return document.getElementById('page-label').textContent === 'page 2'
          && document.getElementById('page-2').getAttribute('aria-current') === 'page'
          && items.join(',') === 'Foxtrot,Golf,Hotel,India,Juliet';
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-pagination-next",
    category: "disclosure",
    source: { local: "disclosure/pagination.html" },
    actions: [
      { do: "click", selector: "#page-next" },
      { do: "click", selector: "#page-next" },
    ],
    assert: {
      expression: `document.getElementById('page-label').textContent === 'page 3' && document.querySelector('#items li').textContent === 'Kilo'`,
      equals: true,
    },
  },
  {
    id: "disclosure-pagination-prev",
    category: "disclosure",
    source: { local: "disclosure/pagination.html" },
    actions: [
      { do: "click", selector: "#page-3" },
      { do: "click", selector: "#page-prev" },
    ],
    assert: {
      expression: `document.getElementById('page-label').textContent === 'page 2' && [...document.querySelectorAll('#items li')].map(li=>li.textContent).includes('Foxtrot')`,
      equals: true,
    },
  },

  // ---- Show more / aria disclosure ----
  {
    id: "disclosure-read-more",
    category: "disclosure",
    source: { local: "disclosure/showmore.html" },
    actions: [{ do: "click", selector: "#toggle" }],
    assert: {
      expression: `document.getElementById('toggle').getAttribute('aria-expanded') === 'true' && document.getElementById('extra').classList.contains('open') && document.getElementById('blurb').dataset.expanded === 'true' && document.getElementById('extra-text').textContent.includes('Full article')`,
      equals: true,
    },
  },
  {
    id: "disclosure-show-more-comments",
    category: "disclosure",
    source: { local: "disclosure/showmore.html" },
    actions: [{ do: "click", selector: "#show-more" }],
    assert: {
      expression: `document.getElementById('show-more').getAttribute('aria-expanded') === 'true' && document.querySelectorAll('#comments li').length === 4 && document.getElementById('c3').textContent.includes('three')`,
      equals: true,
    },
  },
  {
    id: "disclosure-info-panel-aria",
    category: "disclosure",
    source: { local: "disclosure/combo.html" },
    actions: [{ do: "click", selector: "#info-toggle" }],
    assert: {
      expression: `document.getElementById('info-toggle').getAttribute('aria-expanded') === 'true' && !document.getElementById('info-panel').hidden && document.getElementById('info-text').textContent.includes('visible')`,
      equals: true,
    },
  },
  {
    id: "disclosure-drawer-open-close",
    category: "disclosure",
    source: { local: "disclosure/combo.html" },
    actions: [
      { do: "click", selector: "#open-drawer" },
      { do: "click", selector: "#close-drawer" },
    ],
    assert: {
      expression: `document.getElementById('drawer').getAttribute('aria-hidden') === 'true' && document.getElementById('drawer-state').textContent === 'drawer=closed'`,
      equals: true,
    },
  },

  // ---- Stable real sites ----
  {
    id: "disclosure-real-heroku-dropdown",
    category: "disclosure",
    source: { url: "https://the-internet.herokuapp.com/dropdown" },
    actions: [{ do: "select", selector: "#dropdown", value: "2" }],
    assert: {
      expression: `document.getElementById('dropdown').value`,
      equals: "2",
    },
  },
  {
    id: "disclosure-real-heroku-hovers",
    category: "disclosure",
    source: { url: "https://the-internet.herokuapp.com/hovers" },
    actions: [
      { do: "hover", selector: ".figure:nth-child(3) img" },
      { do: "wait", ms: 200 },
    ],
    assert: {
      expression: `(() => {
        const fig = document.querySelector('.figure:nth-child(3)');
        const caption = fig && fig.querySelector('.figcaption');
        if (!caption) return false;
        const style = getComputedStyle(caption);
        return style.display !== 'none' && style.opacity !== '0' && (caption.offsetParent !== null || style.visibility !== 'hidden');
      })()`,
      equals: true,
    },
  },
  {
    id: "disclosure-real-heroku-entry-ad",
    category: "disclosure",
    source: { url: "https://the-internet.herokuapp.com/entry_ad" },
    actions: [
      { do: "wait", ms: 800 },
      { do: "click", selector: ".modal-footer p" },
    ],
    assert: {
      expression: `(() => {
        const modal = document.getElementById('modal');
        if (!modal) return false;
        const style = getComputedStyle(modal);
        return style.display === 'none' || modal.classList.contains('hidden') || !modal.classList.contains('in');
      })()`,
      equals: true,
    },
  },
];
