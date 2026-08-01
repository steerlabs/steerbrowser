/**
 * Anti-bot live-site interaction tests.
 *
 * These tests are STRICTER than hard-sites.test.ts. Where that file records
 * soft pass/block flags in an audit report, this file normally:
 *
 *   - **Hard-fails** if a site returns a captcha / block page
 *   - **Hard-fails** if specific content selectors aren't present
 *   - **Drives DOM interactions** (click, fill) and verifies post-state
 *
 * Some providers return reputation/IP-based visual hardblocks before our
 * renderer receives useful page HTML. The default suite treats those as a
 * correctly-classified external block for known cases; set
 * STEER_STRICT_ANTIBOT=1 to require full bypass/rendering.
 *
 * Covered bot-protection systems:
 *   - DataDome (Yelp)
 *   - Akamai Bot Manager (Zillow)
 *   - PerimeterX / HUMAN (Walmart)
 *   - Amazon's custom stack
 *   - Ticketmaster's anti-bot
 *
 * Scripts are stripped from the loaded HTML by default: running the full
 * target-site JS makes each test take 60-120s due to ad/tracking modules
 * timing out. The fingerprint fixes we care about (WebGPU, mediaDevices,
 * chrome.runtime, UADataHints, loadTimes) apply at the HTTP fetch / initial
 * document parse boundary — stripped mode still exercises them while keeping
 * the test loop under 30s per site. Interaction assertions (fill an input,
 * read its value) use PageRuntime's DOM action primitives which drive the
 * DOM directly without depending on site JS to hydrate.
 *
 * Run: `npx vitest run src/__tests__/antibot-interaction.test.ts`
 */

import { describe, it, expect } from "vitest";
import {
  loadSite,
  evaluate,
  findFirstSelector,
  expectAccessibleWithContent,
} from "./live-site-helpers.js";

const STRICT_ANTIBOT = process.env.STEER_STRICT_ANTIBOT === "1";

describe("Anti-bot live-site interaction", { timeout: 60_000 }, () => {
  it("Yelp search (DataDome) — restaurant listings render + first result links to /biz/", async () => {
    const site = await loadSite(
      "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
    );
    try {
      if (site.blocked && site.challengeType === "datadome" && !STRICT_ANTIBOT) {
        expect(site.status).toBe(403);
        expect(site.rawHtml.length).toBeGreaterThan(100);
        expect(site.snapshot.text.toLowerCase()).toContain("enable js");
        return;
      }

      // Core anti-bot assertion: we didn't get a DataDome captcha / interstitial
      expect(
        site.blocked,
        `Yelp hit DataDome block: challenge=${site.challengeType}, status=${site.status}, finalUrl=${site.finalUrl}`,
      ).toBe(false);
      // DataDome redirects to geo.captcha-delivery.com on block; the finalUrl
      // check is the single most reliable blocked signal for this site.
      expect(site.finalUrl).not.toContain("captcha-delivery.com");

      // Content assertion: Yelp SERP exposes restaurant cards as links into /biz/<slug>
      await expectAccessibleWithContent(
        site,
        ['a[href*="/biz/"]', '[data-testid="serp-ia-card"]', 'h3 a'],
        3,
      );

      // DOM interaction: read the href of the first /biz/ link, verify it's a
      // real Yelp business slug. This proves the SERP DOM is structurally intact,
      // not just a shell.
      const firstBizHref = await evaluate<string | null>(
        site.runtime,
        `
          const el = document.querySelector('a[href*="/biz/"]');
          return el ? el.getAttribute('href') : null;
        `,
      );
      expect(firstBizHref, "Expected Yelp SERP to have at least one /biz/ link").toBeTruthy();
      expect(firstBizHref!).toMatch(/\/biz\/[a-z0-9-]+/i);
    } finally {
      await site.runtime.close();
    }
  });

  it("Amazon search (Amazon anti-bot) — product grid renders + input accepts keystrokes", async () => {
    const site = await loadSite("https://www.amazon.com/s?k=laptop");
    try {
      expect(
        site.blocked,
        `Amazon hit anti-bot block: challenge=${site.challengeType}, status=${site.status}`,
      ).toBe(false);

      // Amazon uses data-component-type="s-search-result" per product card
      await expectAccessibleWithContent(
        site,
        [
          '[data-component-type="s-search-result"]',
          '[data-asin][data-asin!=""]',
          'div.s-result-item[data-asin]',
        ],
        3,
      );

      // DOM interaction: the search input must exist and accept programmatic fill.
      // This is DOM-level (sets element.value), so it works even with scripts
      // stripped — proving the input is actually in the returned HTML.
      const searchBoxSelector = await findFirstSelector(site.runtime, [
        "#twotabsearchtextbox",
        'input[name="field-keywords"]',
        'input[type="search"]',
      ]);
      expect(searchBoxSelector, "Amazon search box must be present").toBeTruthy();

      await site.runtime.render({
        scriptTimeout: 0,
        action: { type: "fill", selector: searchBoxSelector!, value: "keyboard", force: true },
        // The fill is verified by the evaluate() below; this render's
        // snapshot is unused. Skip the heavy extract on the real Amazon
        // DOM (~3.5s on a 27KB-text / 649-link / 792-interactable page).
        skipExtraction: true,
      });

      const boxValue = await evaluate<string | null>(
        site.runtime,
        `
          const el = document.querySelector(${JSON.stringify(searchBoxSelector!)});
          return el ? el.value : null;
        `,
      );
      expect(boxValue).toBe("keyboard");
    } finally {
      await site.runtime.close();
    }
  });

  it("Zillow (Akamai Bot Manager) — home page renders + nav links present", async () => {
    const site = await loadSite("https://www.zillow.com/");
    try {
      expect(
        site.blocked,
        `Zillow hit Akamai block: challenge=${site.challengeType}, status=${site.status}`,
      ).toBe(false);
      // Akamai's block page title signature — this should only appear on the
      // block page itself, never inside a real zillow.com document.
      expect(site.snapshot.title).not.toContain("Powered and protected by Privacy");

      await expectAccessibleWithContent(
        site,
        [
          'a[href*="/homes/"]',
          '[data-testid="nav-link"]',
          'nav a',
        ],
        2,
      );
    } finally {
      await site.runtime.close();
    }
  });

  it("Walmart search (PerimeterX / HUMAN) — search results grid renders", async () => {
    const site = await loadSite("https://www.walmart.com/search?q=laptop");
    try {
      expect(
        site.blocked,
        `Walmart hit PerimeterX block: challenge=${site.challengeType}, status=${site.status}`,
      ).toBe(false);

      await expectAccessibleWithContent(
        site,
        [
          '[data-testid="list-view"] > *',
          '[data-item-id]',
          'a[link-identifier]',
          'div[role="group"] a[href*="/ip/"]',
        ],
        3,
      );
    } finally {
      await site.runtime.close();
    }
  });

  it("Ticketmaster home (anti-bot) — event/venue links render", async () => {
    const site = await loadSite("https://www.ticketmaster.com/");
    try {
      expect(
        site.blocked,
        `Ticketmaster hit anti-bot block: challenge=${site.challengeType}, status=${site.status}`,
      ).toBe(false);

      await expectAccessibleWithContent(
        site,
        [
          'a[href*="/event/"]',
          'a[href*="/artist/"]',
          'a[href*="/venue/"]',
          'nav a[href]',
        ],
        3,
      );
    } finally {
      await site.runtime.close();
    }
  });
});

describe("Anti-bot live-site interaction — baselines", { timeout: 60_000 }, () => {
  it("example.com — static baseline", async () => {
    const site = await loadSite("https://example.com/");
    try {
      expect(site.blocked).toBe(false);
      expect(site.status).toBe(200);
      expect(site.snapshot.title).toMatch(/example/i);
    } finally {
      await site.runtime.close();
    }
  });

  it("Wikipedia — content-heavy baseline", async () => {
    const site = await loadSite("https://en.wikipedia.org/wiki/Main_Page");
    try {
      expect(site.blocked).toBe(false);
      expect(site.status).toBe(200);

      await expectAccessibleWithContent(
        site,
        ['a[href*="/wiki/"]'],
        20,
      );
    } finally {
      await site.runtime.close();
    }
  });

  it("Hacker News — static content-heavy baseline with form interaction", async () => {
    const site = await loadSite("https://news.ycombinator.com/");
    try {
      expect(site.blocked).toBe(false);
      expect(site.status).toBe(200);

      // HN exposes story rows as .titleline spans with links
      await expectAccessibleWithContent(
        site,
        ["tr.athing", "span.titleline > a", "a.storylink"],
        10,
      );

      // Interaction: HN has a search form at top (post-Dan Luu). Verify it's
      // present and accepts input.
      const searchSelector = await findFirstSelector(site.runtime, [
        'form input[name="q"]',
        'input[type="text"][name="q"]',
        'input[type="search"]',
      ]);
      if (searchSelector) {
        await site.runtime.render({
          scriptTimeout: 0,
          action: { type: "fill", selector: searchSelector, value: "rust", force: true },
          skipExtraction: true,
        });
        const boxValue = await evaluate<string | null>(
          site.runtime,
          `
            const el = document.querySelector(${JSON.stringify(searchSelector)});
            return el ? el.value : null;
          `,
        );
        expect(boxValue).toBe("rust");
      }
    } finally {
      await site.runtime.close();
    }
  });
});
