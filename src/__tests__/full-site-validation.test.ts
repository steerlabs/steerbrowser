import { describe, it, expect } from "vitest";
import {
  loadSite,
  evaluate,
  findFirstSelector,
  fillAndVerify,
  fillIfPresent,
  expectStrictlyAccessible,
  expectAccessibleWithContent,
  expectAccessibleWithContentOrKnownChallenge,
} from "./live-site-helpers.js";

describe("Full site validation", { timeout: 180_000 }, () => {
  describe("Tier 1: Heavy SPA / React / Next.js", () => {
    it("GitHub repository page", async () => {
      const site = await loadSite("https://github.com/vercel/next.js");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          readmeLength: number;
          repoTabCount: number;
          fileLinkCount: number;
        }>(
          site.runtime,
          `
            const readmeNode = document.querySelector("#readme, article.markdown-body, .markdown-body");
            return {
              title: document.title,
              readmeLength: (readmeNode?.textContent || "").replace(/\\s+/g, " ").trim().length,
              repoTabCount: document.querySelectorAll(
                'a[href$="/issues"], a[href$="/pulls"], a[href$="/actions"], a[href$="/security"], a[href$="/insights"], a[href$="/commits"]'
              ).length,
              fileLinkCount: Array.from(document.querySelectorAll("a[href]")).filter((node) =>
                /\\/vercel\\/next\\.js\\/(blob|tree)\\//.test(node.href)
              ).length,
            };
          `,
        );

        expect(details.title.toLowerCase()).toContain("next.js");
        expect(site.snapshot.links.length).toBeGreaterThan(20);
        expect(details.readmeLength).toBeGreaterThan(500);
        expect(details.repoTabCount).toBeGreaterThan(3);
        expect(details.fileLinkCount).toBeGreaterThan(20);
      } finally {
        await site.runtime.close();
      }
    });

    it("Vercel docs", async () => {
      const site = await loadSite("https://vercel.com/docs");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasSidebar: boolean;
          mainHeadingCount: number;
          docsLinkCount: number;
        }>(
          site.runtime,
          `
            const docsLinks = Array.from(document.querySelectorAll("a[href]")).filter((node) =>
              /\\/docs(?:\\/|$)/.test(node.getAttribute("href") || node.href)
            );
            return {
              title: document.title,
              hasSidebar: !!document.querySelector('aside, nav[aria-label*="sidebar" i], [class*="sidebar" i]'),
              mainHeadingCount: document.querySelectorAll("main h1, main h2, main h3, h1, h2, h3").length,
              docsLinkCount: docsLinks.length,
            };
          `,
        );

        expect(details.title).toMatch(/vercel/i);
        expect(site.snapshot.links.length).toBeGreaterThan(10);
        expect(details.hasSidebar).toBe(true);
        expect(details.mainHeadingCount).toBeGreaterThan(5);
        expect(details.docsLinkCount).toBeGreaterThan(10);
      } finally {
        await site.runtime.close();
      }
    });

    it("Notion product page", async () => {
      const site = await loadSite("https://www.notion.so/product");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasNav: boolean;
          textLength: number;
        }>(
          site.runtime,
          `
            const text = (document.body?.textContent || "").replace(/\\s+/g, " ").trim();
            return {
              title: document.title,
              hasNav: !!document.querySelector("nav, header nav, [role='navigation']"),
              textLength: text.length,
            };
          `,
        );

        expect(details.title.length).toBeGreaterThan(0);
        expect(details.hasNav).toBe(true);
        expect(details.textLength).toBeGreaterThan(200);
      } finally {
        await site.runtime.close();
      }
    });

    it("Linear features page", async () => {
      const site = await loadSite("https://linear.app/features");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          headingCount: number;
          navLinks: number;
          featureLinks: number;
        }>(
          site.runtime,
          `
            const featureLinks = Array.from(document.querySelectorAll("a[href]")).filter((node) =>
              /^\\/(plan|build|ai|insights|mobile|customer-requests|asks|security)$/.test(node.getAttribute("href") || "")
            );
            return {
              title: document.title,
              headingCount: document.querySelectorAll("h1, h2, h3").length,
              navLinks: document.querySelectorAll("nav a[href], header a[href]").length,
              featureLinks: featureLinks.length,
            };
          `,
        );

        expect(details.title).toMatch(/linear/i);
        expect(details.headingCount).toBeGreaterThan(8);
        expect(details.navLinks).toBeGreaterThan(5);
        expect(details.featureLinks).toBeGreaterThan(5);
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 2: E-commerce", () => {
    it("Amazon search results", async () => {
      const site = await loadSite("https://www.amazon.com/s?k=wireless+mouse");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          searchValue: string;
          priceCount: number;
        }>(
          site.runtime,
          `
            return {
              title: document.title,
              searchValue: document.querySelector("#twotabsearchtextbox, input[name='field-keywords'], input[type='search']")?.value || "",
              priceCount: document.querySelectorAll(".a-price, .a-offscreen, [class*='price' i]").length,
            };
          `,
        );

        expect(details.title.toLowerCase()).toContain("wireless mouse");
        expect(site.snapshot.links.length).toBeGreaterThan(30);
        expect(details.searchValue.toLowerCase()).toContain("wireless");
        expect(details.priceCount).toBeGreaterThan(0);
        await fillAndVerify(
          site.runtime,
          ["#twotabsearchtextbox", "input[name='field-keywords']", "input[type='search']"],
          "usb keyboard",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("eBay search results", async () => {
      const site = await loadSite("https://www.ebay.com/sch/i.html?_nkw=headphones", {
        seed: 0,
        seedFallback: [1],
      });
      try {
        expectStrictlyAccessible(site);
        await expectAccessibleWithContent(
          site,
          [".s-card", "li.s-item", ".srp-results .s-item"],
          5,
        );

        const details = await evaluate<{
          title: string;
          listingCount: number;
          hasSearchForm: boolean;
          hasFilters: boolean;
        }>(
          site.runtime,
          `
            return {
              title: document.title,
              listingCount: document.querySelectorAll(".s-card, li.s-item, .srp-results .s-item").length,
              hasSearchForm: !!document.querySelector("form"),
              hasFilters: !!document.querySelector("#x-refine__group_1, [class*='x-refine' i], [aria-label*='filter' i]"),
            };
          `,
        );

        expect(details.title.toLowerCase()).toContain("headphones");
        expect(details.listingCount).toBeGreaterThan(5);
        expect(details.hasSearchForm).toBe(true);
        expect(details.hasFilters).toBe(true);
        await fillAndVerify(
          site.runtime,
          ["#gh-ac", "input[name='_nkw']", "input[type='search']"],
          "bluetooth speaker",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Etsy search results", async () => {
      const site = await loadSite("https://www.etsy.com/search?q=ceramic+mug");
      try {
        expectStrictlyAccessible(site);
        await expectAccessibleWithContent(
          site,
          ["[data-listing-id]", "[data-search-results] li", "[data-testid*='listing']"],
          5,
        );

        const details = await evaluate<{
          listingCount: number;
          imageCount: number;
        }>(
          site.runtime,
          `
            return {
              listingCount: document.querySelectorAll("[data-listing-id], [data-search-results] li, [data-testid*='listing']").length,
              imageCount: document.querySelectorAll("img").length,
            };
          `,
        );

        expect(details.listingCount).toBeGreaterThan(5);
        expect(details.imageCount).toBeGreaterThan(5);
        await fillAndVerify(
          site.runtime,
          ["input[name='search_query']", "input[data-id='search-query']", "input[type='search']"],
          "wooden cutting board",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Target search results", async () => {
      const site = await loadSite("https://www.target.com/s?searchTerm=coffee+maker");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasSearchInput: boolean;
          categoryLinks: number;
          description: string;
        }>(
          site.runtime,
          `
            return {
              title: document.title,
              hasSearchInput: !!document.querySelector("input[data-test='search-input'], input[aria-label*='search' i], input[type='search']"),
              categoryLinks: document.querySelectorAll("a[href*='/c/'], a[href*='shop-all-categories']").length,
              description: document.querySelector("meta[name='description']")?.getAttribute("content") || "",
            };
          `,
        );

        expect(details.title.toLowerCase()).toContain("coffee maker");
        expect(details.hasSearchInput).toBe(true);
        expect(details.categoryLinks).toBeGreaterThan(1);
        expect(details.description.toLowerCase()).toContain("coffee maker");
        await fillAndVerify(
          site.runtime,
          ["input[data-test='search-input']", "input[aria-label*='search' i]", "input[type='search']"],
          "toaster",
        );
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 3: SaaS / Dashboard UIs", () => {
    it("Stripe API docs", async () => {
      const site = await loadSite("https://stripe.com/docs/api");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          codeBlocks: number;
          hasSidebar: boolean;
        }>(
          site.runtime,
          `
            return {
              codeBlocks: document.querySelectorAll("pre, code, [class*='language-' i]").length,
              hasSidebar: !!document.querySelector("aside, nav[aria-label*='sidebar' i], [class*='sidebar' i]"),
            };
          `,
        );

        expect(site.snapshot.links.length).toBeGreaterThan(50);
        expect(details.codeBlocks).toBeGreaterThan(0);
        expect(details.hasSidebar).toBe(true);
      } finally {
        await site.runtime.close();
      }
    });

    it("Tailwind CSS docs", async () => {
      const site = await loadSite("https://tailwindcss.com/docs/installation");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          codeBlocks: number;
          hasSidebar: boolean;
        }>(
          site.runtime,
          `
            return {
              codeBlocks: document.querySelectorAll("pre, code, [class*='language-' i], [data-rehype-pretty-code-fragment]").length,
              hasSidebar: !!document.querySelector("aside, nav, [class*='sidebar' i], [class*='menu' i], [data-testid*='sidebar' i]"),
            };
          `,
        );

        expect(site.snapshot.text.length).toBeGreaterThan(300);
        expect(details.codeBlocks).toBeGreaterThan(0);
        expect(details.hasSidebar).toBe(true);
        await fillIfPresent(
          site.runtime,
          ["input[type='search']", "input[aria-label*='search' i]"],
          "install",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("MDN Web Docs JavaScript page", async () => {
      const site = await loadSite("https://developer.mozilla.org/en-US/docs/Web/JavaScript");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          articleTextLength: number;
          hasSidebar: boolean;
          hasBreadcrumbs: boolean;
          codeBlocks: number;
        }>(
          site.runtime,
          `
            const article = document.querySelector("main, article, [role='main']");
            return {
              articleTextLength: (article?.textContent || "").replace(/\\s+/g, " ").trim().length,
              hasSidebar: !!document.querySelector("aside, [class*='sidebar' i], nav[aria-label*='sidebar' i], .left-sidebar, .reference-toc"),
              hasBreadcrumbs: !!document.querySelector("nav[aria-label*='breadcrumb' i], .breadcrumb, ol.breadcrumb, [itemtype*='BreadcrumbList'], [class*='breadcrumbs' i], [property='itemListElement']"),
              codeBlocks: document.querySelectorAll("pre, code, [class*='language-' i]").length,
            };
          `,
        );

        expect(details.articleTextLength).toBeGreaterThan(500);
        expect(details.hasSidebar).toBe(true);
        expect(details.hasBreadcrumbs).toBe(true);
        expect(details.codeBlocks).toBeGreaterThan(0);
      } finally {
        await site.runtime.close();
      }
    });

    it("Supabase docs", async () => {
      const site = await loadSite("https://supabase.com/docs");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasSidebar: boolean;
          codeSignals: number;
        }>(
          site.runtime,
          `
            return {
              title: document.title,
              hasSidebar: !!document.querySelector("aside, nav, [class*='sidebar' i], [class*='menu' i], [data-testid*='sidebar' i]"),
              codeSignals: document.querySelectorAll("pre, code, [class*='language-' i], [class*='code' i], [class*='terminal' i], [data-testid*='code' i], button[aria-label*='copy' i]").length,
            };
          `,
        );

        expect(details.title).toMatch(/supabase/i);
        expect(details.hasSidebar).toBe(true);
        expect(site.snapshot.text.length).toBeGreaterThan(500);
        expect(details.codeSignals > 0 || /api|javascript|python|client libraries/i.test(site.snapshot.text)).toBe(true);
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 4: News / Content-Heavy", () => {
    it("New York Times home page", async () => {
      const site = await loadSite("https://www.nytimes.com/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          headlineCount: number;
          navLinks: number;
          sectionLinks: number;
          articleTextLength: number;
        }>(
          site.runtime,
          `
            const articleRoot = document.querySelector("main, article, [role='main']");
            return {
              headlineCount: document.querySelectorAll("article h2, article h3, main h2, main h3").length,
              navLinks: document.querySelectorAll("nav a[href], header a[href]").length,
              sectionLinks: document.querySelectorAll("section a[href], article a[href]").length,
              articleTextLength: (articleRoot?.textContent || "").replace(/\\s+/g, " ").trim().length,
            };
          `,
        );

        expect(details.headlineCount).toBeGreaterThan(3);
        expect(details.navLinks).toBeGreaterThan(10);
        expect(details.sectionLinks).toBeGreaterThan(10);
        expect(details.articleTextLength).toBeGreaterThan(200);
      } finally {
        await site.runtime.close();
      }
    });

    it("The Guardian international page", async () => {
      const site = await loadSite("https://www.theguardian.com/international");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          headlineCount: number;
          navLinks: number;
        }>(
          site.runtime,
          `
            return {
              headlineCount: document.querySelectorAll("main h1, main h2, main h3, article h2, article h3").length,
              navLinks: document.querySelectorAll("nav a[href], header a[href]").length,
            };
          `,
        );

        expect(details.headlineCount).toBeGreaterThan(5);
        expect(details.navLinks).toBeGreaterThan(10);
        expect(site.snapshot.links.length).toBeGreaterThan(30);
      } finally {
        await site.runtime.close();
      }
    });

    it("ESPN home page", async () => {
      const site = await loadSite("https://www.espn.com/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          headlineCount: number;
          navLinks: number;
        }>(
          site.runtime,
          `
            return {
              headlineCount: document.querySelectorAll("article h1, article h2, article h3, section h2, section h3").length,
              navLinks: document.querySelectorAll("nav a[href], header a[href]").length,
            };
          `,
        );

        expect(details.headlineCount).toBeGreaterThan(3);
        expect(details.navLinks).toBeGreaterThan(5);
        expect(site.snapshot.links.length).toBeGreaterThan(50);
      } finally {
        await site.runtime.close();
      }
    });

    it("CNN home page", async () => {
      const site = await loadSite("https://www.cnn.com/");
      try {
        expectStrictlyAccessible(site);

        // CNN's hydration scripts (ads, analytics, content recirculation)
        // keep the V8 runtime busy past the 500ms idle window, so the
        // V8 evaluate path is unreliable here. The engine's snapshot
        // (SSR'd link inventory) is the agent-correct channel.
        expect(site.snapshot.title.length).toBeGreaterThan(0);
        expect(/(cnn|breaking news)/i.test(site.snapshot.title)).toBe(true);
        expect(site.snapshot.links.length).toBeGreaterThan(20);
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 5: Forms / Auth", () => {
    it("GitHub login", async () => {
      const site = await loadSite("https://github.com/login");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          hasUserInput: boolean;
          hasPasswordInput: boolean;
          hasSubmit: boolean;
          hasCsrf: boolean;
        }>(
          site.runtime,
          `
            return {
              hasUserInput: !!document.querySelector("#login_field, input[name='login'], input[type='email']"),
              hasPasswordInput: !!document.querySelector("#password, input[name='password'], input[type='password']"),
              hasSubmit: !!document.querySelector("input[type='submit'], button[type='submit']"),
              hasCsrf: !!document.querySelector("input[name='authenticity_token'][type='hidden']"),
            };
          `,
        );

        expect(details.hasUserInput).toBe(true);
        expect(details.hasPasswordInput).toBe(true);
        expect(details.hasSubmit).toBe(true);
        expect(details.hasCsrf).toBe(true);

        await fillAndVerify(
          site.runtime,
          ["#login_field", "input[name='login']", "input[type='email']"],
          "test@example.com",
        );
        await fillAndVerify(
          site.runtime,
          ["#password", "input[name='password']", "input[type='password']"],
          "testpass123",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("GitHub signup", async () => {
      const site = await loadSite("https://github.com/signup");
      try {
        expectStrictlyAccessible(site);

        const emailSelector = await findFirstSelector(
          site.runtime,
          ["input[name='email']", "input[type='email']", "input[autocomplete='email']"],
        );
        expect(emailSelector).toBeTruthy();
        await fillAndVerify(site.runtime, [emailSelector!], "test@steerbrowser.dev");
      } finally {
        await site.runtime.close();
      }
    });

    it("Stack Overflow tagged JavaScript questions", async () => {
      const site = await loadSite("https://stackoverflow.com/questions/tagged/javascript");
      try {
        expectStrictlyAccessible(site);
        await expectAccessibleWithContent(
          site,
          ["#questions .s-post-summary", ".question-summary", "a[href*='/questions/']"],
          10,
        );

        const details = await evaluate<{
          questionLinks: number;
          voteCounts: number;
          tags: number;
        }>(
          site.runtime,
          `
            return {
              questionLinks: document.querySelectorAll("a[href*='/questions/']").length,
              voteCounts: document.querySelectorAll(".js-vote-count, [itemprop='upvoteCount'], [data-value]").length,
              tags: document.querySelectorAll(".post-tag, .s-tag").length,
            };
          `,
        );

        expect(details.questionLinks).toBeGreaterThan(20);
        expect(details.voteCounts).toBeGreaterThan(0);
        expect(details.tags).toBeGreaterThan(0);
        await fillAndVerify(
          site.runtime,
          ["input[name='q']", "#search", "input[type='search']"],
          "async await",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Reddit programming subreddit", async () => {
      const site = await loadSite("https://www.reddit.com/r/programming/");
      try {
        expectStrictlyAccessible(site);
        await expectAccessibleWithContent(
          site,
          ["a[href*='/r/programming/comments/']", "article", "shreddit-post"],
          3,
        );

        const details = await evaluate<{
          postLinks: number;
          upvoteButtons: number;
          commentLinks: number;
        }>(
          site.runtime,
          `
            return {
              postLinks: document.querySelectorAll("a[href*='/r/programming/comments/']").length,
              upvoteButtons: document.querySelectorAll("[aria-label*='upvote' i], button[aria-label*='upvote' i], [data-click-id='upvote']").length,
              commentLinks: document.querySelectorAll("a[href*='comments']").length,
            };
          `,
        );

        expect(details.postLinks).toBeGreaterThan(3);
        expect(details.upvoteButtons + details.commentLinks).toBeGreaterThan(0);
        expect(site.snapshot.links.length).toBeGreaterThan(15);
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 6: Maps & WebGL", () => {
    it("OpenStreetMap", async () => {
      const site = await loadSite("https://www.openstreetmap.org/#map=4/39/-98", {
        keepScripts: true,
        timeout: 30_000,
        scriptTimeout: 5_000,
      });
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasSearch: boolean;
          hasMap: boolean;
          buttonCount: number;
          attributionLinks: number;
          linkCount: number;
          textLength: number;
        }>(
          site.runtime,
          `
            return {
              title: document.title,
              hasSearch: !!document.querySelector("#query, input[name='query'], input[type='search']"),
              hasMap: !!document.querySelector("#map, .leaflet-container, .map-layout"),
              buttonCount: document.querySelectorAll("button, [role='button']").length,
              attributionLinks: document.querySelectorAll(".leaflet-control-attribution a[href], a[href*='openstreetmap.org']").length,
              linkCount: document.querySelectorAll("a[href]").length,
              textLength: (document.body?.textContent || "").replace(/\\s+/g, " ").trim().length,
            };
          `,
        );

        expect(details.title).toMatch(/openstreetmap/i);
        expect(details.hasSearch).toBe(true);
        expect(details.hasMap).toBe(true);
        expect(details.buttonCount).toBeGreaterThan(5);
        expect(details.attributionLinks).toBeGreaterThan(0);
        expect(details.linkCount).toBeGreaterThan(15);
        expect(details.textLength).toBeGreaterThan(100);
        await fillAndVerify(
          site.runtime,
          ["#query", "input[name='query']", "input[type='search']"],
          "San Francisco",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Chart.js vertical bar sample", async () => {
      const site = await loadSite("https://www.chartjs.org/docs/latest/samples/bar/vertical.html", {
        keepScripts: true,
        timeout: 150_000,
        scriptTimeout: 15_000,
      });
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          title: string;
          hasChart: boolean;
          canvasCount: number;
          actionCount: number;
          tabCount: number;
          datasetCount: number;
          textLength: number;
          pixel: number[] | null;
        }>(
          site.runtime,
          `
            const root = document.querySelector(".chart-editor");
            const vm = root && (root.__vue__ || root.__vueParentComponent?.proxy || root.__vueParentComponent?.ctx);
            const chart = vm?.$refs?.["chart-view"]?.chart?.();
            const canvas = chart?.canvas ?? document.querySelector("canvas");
            const ctx = chart?.ctx ?? canvas?.getContext?.("2d");
            const rawElement = chart?.getDatasetMeta?.(0)?.data?.[0]?.getProps
              ? chart.getDatasetMeta(0).data[0].getProps(["x", "y", "base"], false)
              : null;
            const pixel = rawElement && ctx
              ? Array.from(
                ctx.getImageData(
                  Math.max(0, Math.round(rawElement.x)),
                  Math.max(0, Math.round((rawElement.y + rawElement.base) / 2)),
                  1,
                  1,
                ).data,
              )
              : null;
            return {
              title: document.title,
              hasChart: !!chart,
              canvasCount: document.querySelectorAll("canvas").length,
              actionCount: document.querySelectorAll(".chart-action").length,
              tabCount: document.querySelectorAll(".code-editor-tab").length,
              datasetCount: chart?.data?.datasets?.length ?? 0,
              textLength: (document.body?.textContent || "").replace(/\\s+/g, " ").trim().length,
              pixel,
            };
          `,
        );

        expect(details.title).toMatch(/chart\.js/i);
        expect(details.hasChart).toBe(true);
        expect(details.canvasCount).toBeGreaterThan(0);
        expect(details.actionCount).toBeGreaterThanOrEqual(5);
        expect(details.tabCount).toBeGreaterThanOrEqual(3);
        expect(details.datasetCount).toBeGreaterThanOrEqual(2);
        expect(details.textLength).toBeGreaterThan(100);
        expect(details.pixel?.some((value) => value !== 0)).toBe(true);
      } finally {
        await site.runtime.close();
      }
    });

    it("Three.js examples page", async () => {
      const site = await loadSite("https://threejs.org/examples/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          hasSearch: boolean;
          imageCount: number;
          inputCount: number;
          textLength: number;
        }>(
          site.runtime,
          `
            return {
              hasSearch: !!document.querySelector("#filterInput, #filter, input[type='search']"),
              imageCount: document.querySelectorAll("img").length,
              inputCount: document.querySelectorAll("input").length,
              textLength: (document.body?.textContent || "").replace(/\\s+/g, " ").trim().length,
            };
          `,
        );

        expect(details.hasSearch).toBe(true);
        expect(details.imageCount).toBeGreaterThan(0);
        expect(details.inputCount).toBeGreaterThan(0);
        expect(details.textLength).toBeGreaterThan(20);

        await fillAndVerify(
          site.runtime,
          ["#filterInput", "#filter", "input[type='search']"],
          "basic",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("D3 graph gallery barplot", async () => {
      const site = await loadSite("https://d3-graph-gallery.com/barplot.html");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          imageCount: number;
          textLength: number;
        }>(
          site.runtime,
          `
            return {
              imageCount: document.querySelectorAll("img").length,
              textLength: (document.body?.textContent || "").replace(/\\s+/g, " ").trim().length,
            };
          `,
        );

        expect(site.snapshot.title).toMatch(/bar/i);
        expect(details.imageCount).toBeGreaterThan(5);
        expect(details.textLength).toBeGreaterThan(100);
        expect(site.snapshot.links.length).toBeGreaterThan(10);
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 7: International / Edge Cases", () => {
    it("Yahoo Japan", async () => {
      const site = await loadSite("https://www.yahoo.co.jp/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          hasJapaneseText: boolean;
          hasSearchForm: boolean;
        }>(
          site.runtime,
          `
            const text = document.body?.textContent || "";
            return {
              hasJapaneseText: /[\\u3040-\\u30ff\\u4e00-\\u9fff]/.test(text),
              hasSearchForm: !!document.querySelector("form input[type='search'], form input[name='p'], form input[name='q']"),
            };
          `,
        );

        expect(details.hasJapaneseText).toBe(true);
        expect(site.snapshot.links.length).toBeGreaterThan(20);
        expect(details.hasSearchForm).toBe(true);
      } finally {
        await site.runtime.close();
      }
    });

    it("Al Jazeera Arabic", async () => {
      const site = await loadSite("https://www.aljazeera.net/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          hasArabicText: boolean;
          direction: string;
        }>(
          site.runtime,
          `
            const text = document.body?.textContent || "";
            const direction =
              document.documentElement?.dir ||
              document.body?.dir ||
              getComputedStyle(document.body || document.documentElement).direction;
            return {
              hasArabicText: /[\\u0600-\\u06ff]/.test(text),
              direction,
            };
          `,
        );

        expect(details.hasArabicText).toBe(true);
        expect(details.direction.toLowerCase()).toContain("rtl");
        expect(site.snapshot.links.length).toBeGreaterThan(20);
      } finally {
        await site.runtime.close();
      }
    });

    it("Wikipedia JavaScript article", async () => {
      const site = await loadSite("https://en.wikipedia.org/wiki/JavaScript");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          articleTitle: string;
          hasToc: boolean;
          hasInfobox: boolean;
        }>(
          site.runtime,
          `
            return {
              articleTitle: document.querySelector("#firstHeading, h1")?.textContent?.trim() || document.title,
              hasToc: !!document.querySelector("#toc, .vector-toc, [aria-labelledby='vector-toc-heading']"),
              hasInfobox: !!document.querySelector("table.infobox"),
            };
          `,
        );

        expect(details.articleTitle).toMatch(/javascript/i);
        expect(details.hasToc).toBe(true);
        expect(details.hasInfobox).toBe(true);
        expect(site.snapshot.text.length).toBeGreaterThan(5000);
        expect(site.snapshot.links.length).toBeGreaterThan(100);
        await fillAndVerify(
          site.runtime,
          ["input[name='search']", "#searchInput", "input[type='search']"],
          "TypeScript",
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("USA.gov", async () => {
      const site = await loadSite("https://www.usa.gov/");
      try {
        expectStrictlyAccessible(site);

        const details = await evaluate<{
          hasNav: boolean;
          hasSearch: boolean;
          sectionCount: number;
        }>(
          site.runtime,
          `
            return {
              hasNav: !!document.querySelector("nav, [role='navigation']"),
              hasSearch: !!document.querySelector("input[type='search'], input[name='query'], input[name='keys']"),
              sectionCount: document.querySelectorAll("main section, section").length,
            };
          `,
        );

        expect(details.hasNav).toBe(true);
        expect(details.hasSearch).toBe(true);
        expect(details.sectionCount).toBeGreaterThan(1);
        await fillIfPresent(
          site.runtime,
          ["input[type='search']", "input[name='query']", "input[name='keys']"],
          "passport",
        );
      } finally {
        await site.runtime.close();
      }
    });
  });

  describe("Tier 8: Anti-bot heavy", () => {
    it("Zillow search", async () => {
      const site = await loadSite("https://www.zillow.com/homes/San-Francisco,-CA_rb/");
      try {
        await expectAccessibleWithContentOrKnownChallenge(
          site,
          ["[data-test='property-card']", "article", "a[href*='/homedetails/']"],
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Nike", async () => {
      const site = await loadSite("https://www.nike.com/");
      try {
        await expectAccessibleWithContentOrKnownChallenge(
          site,
          ["a[href]", "button", "nav"],
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Ticketmaster", async () => {
      const site = await loadSite("https://www.ticketmaster.com/");
      try {
        await expectAccessibleWithContentOrKnownChallenge(
          site,
          ["a[href*='event']", "a[href*='venue']", "input[type='search']", "button"],
        );
      } finally {
        await site.runtime.close();
      }
    });

    it("Walmart search", async () => {
      const site = await loadSite("https://www.walmart.com/search?q=laptop");
      try {
        const accessible = await expectAccessibleWithContentOrKnownChallenge(
          site,
          ["[data-item-id]", "[data-testid='item-stack']", "a[href*='/ip/']"],
        );
        if (!accessible) return;

        await fillIfPresent(
          site.runtime,
          ["input[aria-label*='search' i]", "input[type='search']", "input[name='q']"],
          "tablet",
        );
      } finally {
        await site.runtime.close();
      }
    });
  });
});
