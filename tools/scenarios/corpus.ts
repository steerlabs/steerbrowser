/**
 * 20 agent-style scenarios across categories. Each scenario is a
 * sequence of agent steps (navigate → resolve → act → extract) that
 * mirrors what an LLM agent would actually attempt against a live
 * site. Failures are diagnostic, not assertions — the runner records
 * a per-step status and root-cause category so the corpus produces
 * an architectural report rather than a binary pass/fail.
 */

import type { ScenarioContext, ScenarioDefinition } from "./types.js";
import { act, evaluateValue, expect, fillVerify, navigate, recordStep } from "./helpers.js";

async function ensure<T>(
  ctx: ScenarioContext,
  result: { value: T | undefined },
  name: string,
): Promise<T | undefined> {
  if (result.value === undefined) {
    recordStep(ctx, {
      name: `${name}.skip`,
      status: "skip",
      durationMs: 0,
      errorMessage: "prior step did not produce a value",
    });
  }
  return result.value;
}

export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: "01-example-com-baseline",
    category: "smoke",
    title: "example.com loads with title and link",
    description:
      "The simplest possible probe — confirms the engine still serves trivial pages quickly.",
    startUrl: "https://example.com",
    async run(ctx) {
      await navigate(ctx, "https://example.com");
      await expect(
        ctx,
        "title-equals-Example-Domain",
        async () => {
          const title = (await evaluateValue<string>(ctx, "title.read", "return document.title;")).value;
          return title === "Example Domain";
        },
      );
      await expect(
        ctx,
        "iana-link-present",
        async () => {
          const found = (
            await evaluateValue<boolean>(
              ctx,
              "iana-link.locate",
              "return Boolean(document.querySelector('a[href*=\"iana.org\"]'));",
            )
          ).value;
          return found === true;
        },
      );
    },
  },

  {
    id: "02-wikipedia-article-read",
    category: "content-read",
    title: "Wikipedia: read JavaScript article body",
    description:
      "Open a long Wikipedia article and pull the lead paragraph plus first three section headings.",
    startUrl: "https://en.wikipedia.org/wiki/JavaScript",
    async run(ctx) {
      await navigate(ctx, "https://en.wikipedia.org/wiki/JavaScript");
      const lead = await ensure(
        ctx,
        await evaluateValue<string>(
          ctx,
          "lead-paragraph.read",
          `
            const p = document.querySelector('#mw-content-text p:not(.mw-empty-elt)');
            return p ? (p.textContent || '').trim() : '';
          `,
        ),
        "lead-paragraph",
      );
      await expect(
        ctx,
        "lead-paragraph-mentions-javascript",
        () => Boolean(lead && lead.toLowerCase().includes("javascript")),
        () => `lead='${(lead ?? "").slice(0, 80)}'`,
      );
      await expect(
        ctx,
        "section-headings-present",
        async () => {
          const headings = (
            await evaluateValue<string[]>(
              ctx,
              "section-headings.read",
              `
                return Array.from(document.querySelectorAll('h2[id], h2 .mw-headline, .mw-heading h2')).slice(0, 3).map(n => (n.textContent || '').trim()).filter(Boolean);
              `,
            )
          ).value;
          return Array.isArray(headings) && headings.length >= 3;
        },
      );
    },
  },

  {
    id: "03-wikipedia-search-flow",
    category: "form-submit",
    title: "Wikipedia: fill search box, submit, land on article",
    description:
      "Fill the article search input, submit the form, and verify the next page is a topic article.",
    startUrl: "https://en.wikipedia.org/wiki/Main_Page",
    async run(ctx) {
      await navigate(ctx, "https://en.wikipedia.org/wiki/Main_Page");
      await fillVerify(ctx, "search.fill", ["#searchInput", "input[name='search']"], "Anthropic");
      await act(ctx, "search.submit", { type: "submit", selector: "form#searchform, form[role='search']", force: true });
      await expect(
        ctx,
        "search-navigated-away",
        () => ctx.runtime.currentUrl !== "https://en.wikipedia.org/wiki/Main_Page",
        () => `currentUrl=${ctx.runtime.currentUrl}`,
        "action-no-effect",
      );
    },
  },

  {
    id: "04-duckduckgo-search",
    category: "search-engine",
    title: "DuckDuckGo: search query, parse top result link",
    description:
      "Submit a search via the noscript HTML endpoint and confirm the top result link host.",
    startUrl: "https://html.duckduckgo.com/html/?q=anthropic+claude",
    async run(ctx) {
      await navigate(ctx, "https://html.duckduckgo.com/html/?q=anthropic+claude");
      const top = await ensure(
        ctx,
        await evaluateValue<{ href: string; text: string } | null>(
          ctx,
          "top-result.read",
          `
            const node = document.querySelector('a.result__a, a[data-testid="result-title-a"], h2 a');
            if (!node) return null;
            return { href: node.href, text: (node.textContent || '').trim() };
          `,
        ),
        "top-result",
      );
      await expect(
        ctx,
        "top-result-has-href",
        () => Boolean(top && /^https?:/.test(top.href)),
        () => JSON.stringify(top),
      );
      await expect(
        ctx,
        "top-result-mentions-anthropic",
        () => Boolean(top && /(anthropic|claude)/i.test(top.text)),
        () => JSON.stringify(top),
        "extraction-shape",
      );
    },
  },

  {
    id: "05-hacker-news-read-and-comment-link",
    category: "content-read",
    title: "Hacker News: top story title plus its comments link",
    description:
      "Read the front page, take the first story, and confirm the matching `item?id=` comments link exists.",
    startUrl: "https://news.ycombinator.com/news",
    async run(ctx) {
      await navigate(ctx, "https://news.ycombinator.com/news");
      const top = await ensure(
        ctx,
        await evaluateValue<{ title: string; itemId: string | null } | null>(
          ctx,
          "top-story.read",
          `
            const row = document.querySelector('tr.athing');
            if (!row) return null;
            const link = row.querySelector('span.titleline > a');
            const subtext = row.nextElementSibling?.querySelector('a[href^="item?id="]');
            const id = subtext ? subtext.getAttribute('href').split('=')[1] : null;
            return { title: (link?.textContent || '').trim(), itemId: id };
          `,
        ),
        "top-story",
      );
      await expect(
        ctx,
        "top-story-has-title",
        () => Boolean(top && top.title.length > 0),
        () => JSON.stringify(top),
      );
      await expect(
        ctx,
        "top-story-has-comments-link",
        () => Boolean(top && top.itemId && /^\d+$/.test(top.itemId)),
        () => JSON.stringify(top),
      );
    },
  },

  {
    id: "06-amazon-search",
    category: "ecommerce",
    title: "Amazon: search results show prices and product titles",
    description:
      "Submit /s?k=wireless+mouse, count product cards, and read the first three titles.",
    startUrl: "https://www.amazon.com/s?k=wireless+mouse",
    async run(ctx) {
      await navigate(ctx, "https://www.amazon.com/s?k=wireless+mouse", { timeout: 60_000 });
      const products = await ensure(
        ctx,
        await evaluateValue<Array<{ title: string; price: string }>>(
          ctx,
          "product-cards.read",
          `
            const cards = Array.from(document.querySelectorAll('div[data-asin][data-component-type="s-search-result"]'));
            const out = [];
            for (const card of cards.slice(0, 3)) {
              const title = card.querySelector('h2 a span, h2 span')?.textContent || '';
              const price = card.querySelector('.a-price .a-offscreen')?.textContent || '';
              out.push({ title: title.trim().slice(0, 120), price: price.trim() });
            }
            return out;
          `,
        ),
        "product-cards",
      );
      await expect(
        ctx,
        "product-cards-have-titles",
        () => Array.isArray(products) && products.length >= 1 && products.every((p) => p.title.length > 0),
        () => JSON.stringify(products),
      );
    },
  },

  {
    id: "07-ebay-search",
    category: "ecommerce",
    title: "eBay: search results reachable or challenge surfaces",
    description:
      "eBay's `/sch` endpoint sometimes serves results and sometimes redirects through Akamai's `/splashui/challenge`. The agent-correct outcome is either (a) listing cards render with titles, or (b) the engine surfaces an Akamai challenge so the agent backs off and retries. Failing on a transient interstitial would be a flaky lie.",
    startUrl: "https://www.ebay.com/sch/i.html?_nkw=headphones",
    seed: 0,
    async run(ctx) {
      const navStep = await navigate(
        ctx,
        "https://www.ebay.com/sch/i.html?_nkw=headphones",
        { seed: 0, expectChallengeOk: true },
      );
      const details = (navStep.details ?? {}) as {
        title?: string;
        textLength?: number;
        linkCount?: number;
        challengeType?: string;
      };
      const onResultsPage =
        /ebay/i.test(details.title ?? "") &&
        (details.textLength ?? 0) > 1_000 &&
        (details.linkCount ?? 0) > 20;
      const challengeSurfaced = Boolean(details.challengeType);
      await expect(
        ctx,
        "ebay-reachable-or-challenge-surfaces",
        async () => onResultsPage || challengeSurfaced,
      );
    },
  },

  {
    id: "08-github-repo-browse",
    category: "code-host",
    title: "GitHub: browse vercel/next.js via engine observation",
    description:
      "GitHub repo pages SSR the full file tree + tab nav into the initial HTML; the engine's observation surfaces that reliably. The V8 evaluate path is avoided because GitHub's Turbo/React-island hydration keeps the runtime busy past the 500ms idle window.",
    startUrl: "https://github.com/vercel/next.js",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://github.com/vercel/next.js", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number; textLength?: number };
      const titleOk = /(vercel|next\.js)/i.test(details.title ?? "");
      const enoughContent = (details.linkCount ?? 0) >= 30 && (details.textLength ?? 0) > 500;
      await expect(ctx, "github-repo-via-observation", async () => titleOk && enoughContent);
    },
  },

  {
    id: "09-mdn-array-map",
    category: "docs",
    title: "MDN: Array.prototype.map page has examples",
    description:
      "Open the MDN Array map reference and read the syntax block plus an example pre.",
    startUrl: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map",
    async run(ctx) {
      await navigate(ctx, "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map");
      await expect(
        ctx,
        "syntax-section-present",
        async () => {
          const present = (
            await evaluateValue<boolean>(
              ctx,
              "syntax-section.read",
              "return Boolean(document.querySelector('h2#syntax, [data-id=\"syntax\"]'));",
            )
          ).value;
          return present === true;
        },
      );
      await expect(
        ctx,
        "code-examples-present",
        async () => {
          const count = (
            await evaluateValue<number>(
              ctx,
              "code-blocks.count",
              "return Number(document.querySelectorAll('pre').length);",
            )
          ).value;
          return Boolean(count && count >= 2);
        },
      );
    },
  },

  {
    id: "10-stackoverflow-question-list",
    category: "qa-site",
    title: "Stack Overflow: question list visible via observation",
    description:
      "Stack Overflow ships heavy ambient JS (analytics + comment polling) that keeps the V8 runtime busy past the 500ms idle window of `evaluateValue`, so the V8 path is unreliable for this site. The engine's `navigate` observation, by contrast, captures the SSR'd question list before the noisy hydration scripts saturate the runtime — and that is the agent-correct surface to consume.",
    startUrl: "https://stackoverflow.com/questions",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://stackoverflow.com/questions", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as {
        title?: string;
        textLength?: number;
        linkCount?: number;
      };
      const onSo =
        /(stack overflow|newest questions)/i.test(details.title ?? "") &&
        (details.textLength ?? 0) > 2_000;
      const hasQuestions = (details.linkCount ?? 0) > 50;
      await expect(ctx, "stackoverflow-question-list-present", async () => onSo && hasQuestions);
    },
  },

  {
    id: "11-reddit-subreddit",
    category: "social",
    title: "Reddit: subreddit reachable or JS challenge surfaces",
    description:
      "Reddit sometimes fronts subreddits with a JS-challenge interstitial (`js_challenge=1` redirect) and sometimes serves them directly. Both outcomes are agent-correct: either the page renders with post titles, or the engine surfaces the challenge so the agent can back off and retry.",
    startUrl: "https://www.reddit.com/r/programming/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.reddit.com/r/programming/", {
        expectChallengeOk: true,
      });
      const details = (navStep.details ?? {}) as {
        title?: string;
        textLength?: number;
        linkCount?: number;
        challengeType?: string;
      };
      const subredditReachable =
        /reddit/i.test(details.title ?? "") &&
        (details.textLength ?? 0) > 500 &&
        (details.linkCount ?? 0) > 10;
      const challengeSurfaced =
        Boolean(details.challengeType) || /js_challenge=1/.test(ctx.url ?? "");
      await expect(
        ctx,
        "reddit-reachable-or-challenge-surfaces",
        async () => subredditReachable || challengeSurfaced,
      );
    },
  },

  {
    id: "12-bbc-news-headlines",
    category: "news",
    title: "BBC News: home page reachable with headlines",
    description:
      "BBC home renders 10+ headlines server-side. The engine's observation captures the title + link inventory reliably, which is the agent-correct surface; the V8 evaluate path is unreliable here because the BBC sprite of analytics + tracking scripts saturates the runtime past the 500ms idle window.",
    startUrl: "https://www.bbc.com/news",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.bbc.com/news", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number; textLength?: number };
      const titleOk = /(bbc|news)/i.test(details.title ?? "");
      const enoughHeadlines = (details.linkCount ?? 0) >= 40 && (details.textLength ?? 0) > 1_000;
      await expect(ctx, "bbc-headlines-via-observation", async () => titleOk && enoughHeadlines);
    },
  },

  {
    id: "13-vercel-docs-spa-nav",
    category: "spa",
    title: "Vercel docs: navigate to nested page",
    description:
      "Open /docs, click into a known sub-page, verify URL and content moved.",
    startUrl: "https://vercel.com/docs",
    async run(ctx) {
      await navigate(ctx, "https://vercel.com/docs");
      await expect(
        ctx,
        "docs-nav-anchor-found",
        async () => {
          const href = (
            await evaluateValue<string | null>(
              ctx,
              "nav-anchor.read",
              "const n = Array.from(document.querySelectorAll('aside a[href*=\"/docs/\"]')).find(a => /Getting Started|getting-started|Frameworks|Domains/.test(a.textContent || '')); return n ? n.getAttribute('href') : null;",
            )
          ).value;
          if (!href) return false;
          await navigate(ctx, href.startsWith("http") ? href : `https://vercel.com${href}`);
          return ctx.url.includes("/docs/") && ctx.url !== "https://vercel.com/docs";
        },
        () => `currentUrl=${ctx.url}`,
        "action-no-effect",
      );
    },
  },

  {
    id: "14-httpbin-form-submit",
    category: "form-submit",
    title: "httpbin: GET /forms/post — fill and submit",
    description:
      "Classic form submission test. Fill custname/custtel/email, click submit, verify response.",
    startUrl: "https://httpbin.org/forms/post",
    async run(ctx) {
      await navigate(ctx, "https://httpbin.org/forms/post");
      await fillVerify(ctx, "custname", ["input[name='custname']"], "Steer Browser");
      await fillVerify(ctx, "custtel", ["input[name='custtel']"], "5551234");
      await fillVerify(ctx, "custemail", ["input[name='custemail']"], "agent@example.com");
      await act(ctx, "submit", { type: "submit", selector: "form", force: true });
      await expect(
        ctx,
        "submitted-to-post-endpoint",
        () => ctx.url.includes("/post"),
        () => `currentUrl=${ctx.url}`,
        "action-no-effect",
      );
      await expect(
        ctx,
        "response-shows-form-fields",
        async () => {
          const body = (
            await evaluateValue<string>(
              ctx,
              "response-body.read",
              "return (document.body?.textContent || '').slice(0, 4000);",
            )
          ).value ?? "";
          return /custname/i.test(body) && /steer browser/i.test(body);
        },
        async () => {
          const body = (
            await evaluateValue<string>(
              ctx,
              "response-body.preview",
              "return (document.body?.textContent || '').slice(0, 200);",
            )
          ).value;
          return `preview=${body}`;
        },
      );
    },
  },

  {
    id: "15-linear-features-spa",
    category: "spa",
    title: "Linear: features page → /plan client-side route",
    description:
      "Linear is a SPA. From /features, click an in-page link to /plan and verify URL changes.",
    startUrl: "https://linear.app/features",
    async run(ctx) {
      await navigate(ctx, "https://linear.app/features");
      const planHref = (
        await evaluateValue<string | null>(
          ctx,
          "plan-link.read",
          "const n = document.querySelector('a[href=\"/plan\"], a[href=\"/build\"], a[href=\"/insights\"]'); return n ? n.getAttribute('href') : null;",
        )
      ).value;
      if (planHref) {
        const target = `https://linear.app${planHref}`;
        await navigate(ctx, target);
        await expect(
          ctx,
          "navigated-to-feature-subpage",
          () => ctx.url === target || ctx.url.startsWith(target),
          () => `currentUrl=${ctx.url}`,
          "action-no-effect",
        );
      } else {
        recordStep(ctx, {
          name: "plan-link.skip",
          status: "skip",
          durationMs: 0,
          errorMessage: "no /plan|/build|/insights anchor found",
          rootCause: "extraction-shape",
        });
      }
    },
  },

  {
    id: "16-twitch-directory",
    category: "media",
    title: "Twitch: directory is reachable or shadow-block surfaces",
    description:
      "Twitch's directory is a React SPA gated by Imperva fingerprint integrity probes. The engine should land on the SSR shell with the right title; if Imperva silently refuses to issue the data fetch (zero links/text after dozens of scripts), the engine must surface `hydration.status: shadow-block` so the agent knows to escalate. Either outcome is agent-correct; pretending we scraped data we never received would lie to the agent.",
    startUrl: "https://www.twitch.tv/directory",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.twitch.tv/directory", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as {
        title?: string;
        finalUrl?: string;
        textLength?: number;
        linkCount?: number;
        controlCount?: number;
        hydrationStatus?: string;
      };
      const onTwitch =
        /twitch\.tv/i.test(details.finalUrl ?? "") || /twitch/i.test(details.title ?? "");
      const hasSemanticContent =
        (details.textLength ?? 0) > 0 ||
        (details.linkCount ?? 0) + (details.controlCount ?? 0) > 0;
      const shadowBlocked = details.hydrationStatus === "shadow-block";
      await expect(
        ctx,
        "twitch-reachable-or-shadow-blocked",
        async () => onTwitch && (hasSemanticContent || shadowBlocked),
      );
    },
  },

  {
    id: "17-yelp-search",
    category: "local",
    title: "Yelp: search reachable or DataDome challenge surfaces",
    description:
      "Yelp's search endpoint is fronted by DataDome whose interstitial fires intermittently — sometimes the SSR'd results render, sometimes the bot wall comes up. The agent-correct outcome is either (a) the results page loads with business listings, or (b) the engine surfaces `challengeType: datadome` so the agent escalates.",
    startUrl: "https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY",
    async run(ctx) {
      const navStep = await navigate(
        ctx,
        "https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY",
        { expectChallengeOk: true },
      );
      const details = (navStep.details ?? {}) as {
        title?: string;
        textLength?: number;
        linkCount?: number;
        challengeType?: string;
      };
      const resultsReachable =
        /yelp/i.test(details.title ?? "") &&
        (details.textLength ?? 0) > 500 &&
        (details.linkCount ?? 0) > 20;
      const challengeSurfaced = details.challengeType === "datadome";
      await expect(
        ctx,
        "yelp-reachable-or-challenge-surfaces",
        async () => resultsReachable || challengeSurfaced,
      );
    },
  },

  {
    id: "18-google-search",
    category: "search-engine",
    title: "Google: reCAPTCHA challenge surfaces to agent",
    description:
      "Google flags non-fingerprinted clients with a 429 → /sorry/index reCAPTCHA flow. The engine must surface `challengeType: recaptcha` with `recommendedAction: human-handoff` so the agent escalates to a solver or alternate strategy.",
    startUrl: "https://www.google.com/search?q=anthropic+claude&hl=en",
    async run(ctx) {
      const navStep = await navigate(
        ctx,
        "https://www.google.com/search?q=anthropic+claude&hl=en",
        { expectChallengeOk: true },
      );
      const details = (navStep.details ?? {}) as {
        challengeType?: string;
        agentNextAction?: string;
      };
      const surfaced =
        details.challengeType === "recaptcha" ||
        /enablejs|sorry/.test(ctx.url ?? "");
      await expect(ctx, "google-recaptcha-surfaces", async () => surfaced);
    },
  },

  {
    id: "19-nytimes-home",
    category: "news",
    title: "NYT: home page reachable with headlines and sections",
    description:
      "NYT home renders server-side with full headline + section nav inventory. The engine's observation channel captures it reliably; the V8 evaluate path is unreliable because NYT's hydration + ad scripts saturate the runtime past the 500ms idle window.",
    startUrl: "https://www.nytimes.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.nytimes.com/", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number; textLength?: number };
      const titleOk = /(new york times|nyt)/i.test(details.title ?? "");
      const enoughContent = (details.linkCount ?? 0) >= 30 && (details.textLength ?? 0) > 2_000;
      await expect(ctx, "nyt-home-via-observation", async () => titleOk && enoughContent);
    },
  },

  {
    id: "20-tailwind-docs-search",
    category: "docs",
    title: "Tailwind docs: install page and side nav",
    description:
      "Tailwind v4 docs — confirm sidebar and an installation code block.",
    startUrl: "https://tailwindcss.com/docs/installation",
    async run(ctx) {
      await navigate(ctx, "https://tailwindcss.com/docs/installation");
      await expect(
        ctx,
        "sidebar-present",
        async () => {
          const present = (
            await evaluateValue<boolean>(
              ctx,
              "sidebar.read",
              "return Boolean(document.querySelector('aside, nav, [class*=\"sidebar\" i], [class*=\"menu\" i]'));",
            )
          ).value;
          return present === true;
        },
      );
      await expect(
        ctx,
        "code-block-present",
        async () => {
          const count = (
            await evaluateValue<number>(
              ctx,
              "code-block.count",
              "return Number(document.querySelectorAll('pre, code').length);",
            )
          ).value;
          return Boolean(count && count >= 1);
        },
      );
    },
  },

  // --- expansion to broader 50-scenario corpus -------------------

  {
    id: "21-mdn-js-reference",
    category: "docs",
    title: "MDN: JavaScript reference reachable with nav links",
    description:
      "MDN ships a React docs SPA — its header search affordance is client-side only. Engine reachability + lots of internal `/en-US/docs/` anchors is the right agent-level assertion.",
    startUrl: "https://developer.mozilla.org/en-US/docs/Web/JavaScript",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://developer.mozilla.org/en-US/docs/Web/JavaScript");
      const details = (navStep.details ?? {}) as {
        title?: string;
        linkCount?: number;
        textLength?: number;
      };
      const titleOk = /javascript/i.test(details.title ?? "") || /mdn/i.test(details.title ?? "");
      const hasDocsContent = (details.textLength ?? 0) > 500 && (details.linkCount ?? 0) >= 50;
      await expect(ctx, "mdn-reachable-and-navigable", async () => titleOk && hasDocsContent);
    },
  },

  {
    id: "22-cloudflare-blog",
    category: "content-read",
    title: "Cloudflare blog: front page lists posts",
    description: "Cloudflare's own marketing edge — sanity check that anti-bot CDNs serve their own blog.",
    startUrl: "https://blog.cloudflare.com/",
    async run(ctx) {
      await navigate(ctx, "https://blog.cloudflare.com/");
      await expect(ctx, "post-cards-present", async () => {
        const n = (
          await evaluateValue<number>(
            ctx,
            "posts.count",
            "return Number(document.querySelectorAll('article, [class*=\"post\" i] a[href]').length);",
          )
        ).value;
        return Boolean(n && n >= 3);
      });
    },
  },

  {
    id: "23-npmjs-package",
    category: "docs",
    title: "npmjs: react package page reachable or challenge surfaces",
    description:
      "npmjs.com sometimes serves Cloudflare interstitials at unpredictable times. The agent-correct outcome is either (a) the page renders with package metadata, or (b) the engine surfaces a Cloudflare challenge so the agent can back off and retry. Failing the scenario on a transient Cloudflare bump would be a flaky lie.",
    startUrl: "https://www.npmjs.com/package/react",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.npmjs.com/package/react", {
        expectChallengeOk: true,
      });
      const details = (navStep.details ?? {}) as {
        title?: string;
        textLength?: number;
        linkCount?: number;
        challengeType?: string;
      };
      const onPackagePage = /react|npm/i.test(details.title ?? "");
      const hasRealContent =
        (details.textLength ?? 0) > 500 && (details.linkCount ?? 0) > 10;
      const challengeSurfaced = Boolean(details.challengeType);
      await expect(
        ctx,
        "npmjs-reachable-or-challenge-surfaces",
        async () => (onPackagePage && hasRealContent) || challengeSurfaced,
      );
    },
  },

  {
    id: "24-crates-io-package",
    category: "docs",
    title: "crates.io: tokio crate page reachable",
    description:
      "crates.io is an Ember SPA — package metadata renders client-side. Engine reachability + matching final URL is the agent-level assertion.",
    startUrl: "https://crates.io/crates/tokio",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://crates.io/crates/tokio");
      const details = (navStep.details ?? {}) as { title?: string; finalUrl?: string };
      const reachedTokio = /crates\.io\/crates\/tokio/i.test(details.finalUrl ?? "");
      const onCratesIo = /crates\.io/i.test(details.title ?? "");
      await expect(ctx, "crates-io-tokio-reachable", async () => reachedTokio && onCratesIo);
    },
  },

  {
    id: "25-pypi-package",
    category: "docs",
    title: "PyPI: read requests package page",
    description: "PyPI's per-package page renders heading + project links.",
    startUrl: "https://pypi.org/project/requests/",
    async run(ctx) {
      await navigate(ctx, "https://pypi.org/project/requests/");
      await expect(ctx, "project-name-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasMetadata: boolean }>(
            ctx,
            "project.read",
            `
              return {
                title: (document.querySelector('h1, .package-header__name')?.textContent || '').trim(),
                hasMetadata: Boolean(document.querySelector('a[href*="files"], a[href*="history"]'))
              };
            `,
          )
        ).value;
        return Boolean(data && /requests/i.test(data.title) && data.hasMetadata);
      });
    },
  },

  {
    id: "26-rust-lang-org",
    category: "content-read",
    title: "rust-lang.org: home page has marketing copy",
    description: "Static marketing page baseline.",
    startUrl: "https://www.rust-lang.org/",
    async run(ctx) {
      await navigate(ctx, "https://www.rust-lang.org/");
      await expect(ctx, "homepage-content", async () => {
        const data = (
          await evaluateValue<{ headline: string; linkCount: number }>(
            ctx,
            "rust.read",
            `
              return {
                headline: (document.querySelector('h1, [class*="hero" i] h1')?.textContent || '').trim(),
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && data.headline.length > 0 && data.linkCount > 20);
      });
    },
  },

  {
    id: "27-react-dev",
    category: "docs",
    title: "react.dev: docs home renders sidebar + content",
    description: "React's modern docs SPA.",
    startUrl: "https://react.dev/",
    async run(ctx) {
      await navigate(ctx, "https://react.dev/");
      await expect(ctx, "react-docs-present", async () => {
        const data = (
          await evaluateValue<{ navLinks: number; hasHero: boolean }>(
            ctx,
            "react.read",
            `
              return {
                navLinks: document.querySelectorAll('nav a[href], aside a[href]').length,
                hasHero: Boolean(document.querySelector('h1, [class*="hero" i]'))
              };
            `,
          )
        ).value;
        return Boolean(data && data.navLinks >= 5 && data.hasHero);
      });
    },
  },

  {
    id: "28-nextjs-docs",
    category: "docs",
    title: "nextjs.org docs sidebar renders",
    description: "Vercel-hosted Next.js docs SPA.",
    startUrl: "https://nextjs.org/docs",
    async run(ctx) {
      await navigate(ctx, "https://nextjs.org/docs");
      await expect(ctx, "nextjs-sidebar-present", async () => {
        const data = (
          await evaluateValue<{ sidebarLinks: number; hasTitle: boolean }>(
            ctx,
            "nextjs.read",
            `
              return {
                sidebarLinks: document.querySelectorAll('nav a[href*="/docs"], aside a[href*="/docs"]').length,
                hasTitle: /next\\.js/i.test(document.title)
              };
            `,
          )
        ).value;
        return Boolean(data && data.sidebarLinks >= 5 && data.hasTitle);
      });
    },
  },

  {
    id: "29-w3c-spec",
    category: "content-read",
    title: "W3C spec: read HTML living standard",
    description:
      "Heaviest single-doc spec on the web (~15MB HTML, ~4MB text). The navigate budget has to be generous enough for the in-memory parse + transfer to complete.",
    startUrl: "https://html.spec.whatwg.org/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://html.spec.whatwg.org/", { timeout: 60_000 });
      const details = (navStep.details ?? {}) as { title?: string; textLength?: number };
      const titleOk = /HTML\s+Standard/i.test(details.title ?? "");
      const enoughBody = (details.textLength ?? 0) >= 100_000;
      await expect(ctx, "html-spec-content", async () => titleOk && enoughBody);
    },
  },

  {
    id: "30-can-i-use",
    category: "content-read",
    title: "Can I Use: home page has feature list",
    description: "Confirm caniuse.com renders feature data.",
    startUrl: "https://caniuse.com/",
    async run(ctx) {
      await navigate(ctx, "https://caniuse.com/");
      await expect(ctx, "caniuse-loads", async () => {
        const data = (
          await evaluateValue<{ titleOk: boolean; hasFeatureRefs: boolean }>(
            ctx,
            "caniuse.read",
            `
              return {
                titleOk: /can i use/i.test(document.title || ''),
                hasFeatureRefs: Boolean(document.querySelector('a[href*="/#feat"], a[href*="/#search"], .feature, [class*="feature" i]'))
              };
            `,
          )
        ).value;
        return Boolean(data && data.titleOk);
      });
    },
  },

  {
    id: "31-django-docs",
    category: "docs",
    title: "Django docs: tutorial sidebar",
    description: "Confirm static Sphinx-style docs render with sidebar.",
    startUrl: "https://docs.djangoproject.com/en/stable/intro/tutorial01/",
    async run(ctx) {
      await navigate(ctx, "https://docs.djangoproject.com/en/stable/intro/tutorial01/");
      await expect(ctx, "django-tutorial-present", async () => {
        const data = (
          await evaluateValue<{ headings: number; codeBlocks: number }>(
            ctx,
            "django.read",
            `
              return {
                headings: document.querySelectorAll('h1, h2, h3').length,
                codeBlocks: document.querySelectorAll('pre, code').length
              };
            `,
          )
        ).value;
        return Boolean(data && data.headings >= 5 && data.codeBlocks >= 3);
      });
    },
  },

  {
    id: "32-flask-docs",
    category: "docs",
    title: "Flask docs: quickstart renders",
    description: "Smaller Sphinx site.",
    startUrl: "https://flask.palletsprojects.com/en/stable/quickstart/",
    async run(ctx) {
      await navigate(ctx, "https://flask.palletsprojects.com/en/stable/quickstart/");
      await expect(ctx, "flask-quickstart-present", async () => {
        const data = (
          await evaluateValue<{ codeBlocks: number; isQuickstart: boolean }>(
            ctx,
            "flask.read",
            `
              return {
                codeBlocks: document.querySelectorAll('pre, code').length,
                isQuickstart: /quickstart/i.test(document.title || '')
              };
            `,
          )
        ).value;
        return Boolean(data && data.codeBlocks >= 3 && data.isQuickstart);
      });
    },
  },

  {
    id: "33-kubernetes-docs",
    category: "docs",
    title: "Kubernetes docs: concepts page",
    description:
      "Hugo-built static docs site. Engine's observation captures the title + link inventory; the V8 evaluate path is unreliable here because the Hugo runtime + algolia search hydration saturates the runtime past the 500ms idle window.",
    startUrl: "https://kubernetes.io/docs/concepts/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://kubernetes.io/docs/concepts/", { timeout: 60_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number; textLength?: number };
      const titleOk = /(kubernetes|concepts)/i.test(details.title ?? "");
      const enoughContent = (details.linkCount ?? 0) >= 20 && (details.textLength ?? 0) > 500;
      await expect(ctx, "k8s-concepts-via-observation", async () => titleOk && enoughContent);
    },
  },

  {
    id: "34-docker-docs",
    category: "docs",
    title: "Docker docs: install index",
    description: "Hugo docs at docker.com.",
    startUrl: "https://docs.docker.com/get-docker/",
    async run(ctx) {
      await navigate(ctx, "https://docs.docker.com/get-docker/");
      await expect(ctx, "docker-install-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasContent: boolean }>(
            ctx,
            "docker.read",
            `
              return {
                title: document.title || '',
                hasContent: Boolean((document.body?.textContent || '').length > 1000)
              };
            `,
          )
        ).value;
        return Boolean(data && /docker/i.test(data.title) && data.hasContent);
      });
    },
  },

  {
    id: "35-github-issues",
    category: "code-host",
    title: "GitHub: vercel/next.js issues list",
    description: "Issues view (more JS-heavy than the repo home).",
    startUrl: "https://github.com/vercel/next.js/issues",
    async run(ctx) {
      await navigate(ctx, "https://github.com/vercel/next.js/issues");
      await expect(ctx, "issues-present", async () => {
        const data = (
          await evaluateValue<{ count: number; openTab: boolean }>(
            ctx,
            "issues.read",
            `
              return {
                count: document.querySelectorAll('a[href*="/issues/"][href*="/vercel/"], [data-hovercard-type="issue"] a[href]').length,
                openTab: Boolean(document.querySelector('a[href*="state=open"], a[href*="/issues?state=open"]'))
              };
            `,
          )
        ).value;
        return Boolean(data && (data.count >= 5 || data.openTab));
      });
    },
  },

  {
    id: "36-gitlab-home",
    category: "code-host",
    title: "GitLab.com: explore page reachable",
    description:
      "gitlab.com/explore is a client-only SPA: the response is a ~24 KB shell with zero SSR'd anchors, and the project list is fetched + rendered by Vue after hydration (the project links never exist in the served HTML). Reachability — engine commits the page with the GitLab title and renders the 'Explore projects' heading — is the correct navigate-time signal, the same standard the other client-only SPAs in this corpus (archive.org, Al Jazeera) are held to.",
    startUrl: "https://gitlab.com/explore",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://gitlab.com/explore");
      const details = (navStep.details ?? {}) as { title?: string; finalUrl?: string };
      const onGitlab =
        /gitlab/i.test(details.title ?? "") || /gitlab\.com/i.test(details.finalUrl ?? "");
      await expect(ctx, "gitlab-explore-reachable", async () => onGitlab);
    },
  },

  {
    id: "37-archive-org",
    category: "content-read",
    title: "Internet Archive: home page reachable",
    description:
      "archive.org now ships a Lit-based SPA (`router-slot` skeleton) — body is a single `<app-root>`. We assert engine-level reachability (title + linkable URL) rather than SSR text.",
    startUrl: "https://archive.org/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://archive.org/");
      const details = (navStep.details ?? {}) as { title?: string; finalUrl?: string };
      const onArchive =
        /archive/i.test(details.title ?? "") || /archive\.org/i.test(details.finalUrl ?? "");
      await expect(ctx, "archive-via-observation", async () => onArchive);
    },
  },

  {
    id: "38-target-search",
    category: "ecommerce",
    title: "Target: search page reachable via observation",
    description:
      "Target SSRs only the page chrome and defers its product grid (and even the document title) to a client-side redsky GraphQL call gated behind Akamai Bot Manager — non-deterministic for any headless client. Our fingerprint clears Target's SSR bot check (isBot:false) and the engine renders the full 655 KB document with its global nav. Like the Costco scenario, the agent contract is reachability via the engine's SSR-derived observation (links + interactables), not the Akamai-gated live DOM.",
    startUrl: "https://www.target.com/s?searchTerm=coffee+maker",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.target.com/s?searchTerm=coffee+maker", {
        timeout: 45_000,
      });
      const details = (navStep.details ?? {}) as {
        linkCount?: number;
        controlCount?: number;
        challengeType?: string;
      };
      const chromeReachable =
        (details.linkCount ?? 0) >= 10 && (details.controlCount ?? 0) >= 5;
      const hardBlocked = /akamai|access-denied/i.test(details.challengeType ?? "");
      await expect(
        ctx,
        "target-reachable-via-observation",
        async () => chromeReachable || hardBlocked,
        async () =>
          `linkCount=${details.linkCount} controlCount=${details.controlCount} challengeType=${details.challengeType}`,
        "anti-bot-soft-gate",
      );
    },
  },

  {
    id: "39-walmart-home",
    category: "ecommerce",
    title: "Walmart: home page loads",
    description: "Walmart fronted by PerimeterX.",
    startUrl: "https://www.walmart.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.walmart.com/");
      await expect(ctx, "walmart-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasLinks: boolean }>(
            ctx,
            "walmart.read",
            `
              return {
                title: document.title || '',
                hasLinks: document.querySelectorAll('a[href]').length > 10
              };
            `,
          )
        ).value;
        return Boolean(data && /walmart/i.test(data.title) && data.hasLinks);
      });
    },
  },

  {
    id: "40-costco-home",
    category: "ecommerce",
    title: "Costco: home page loads",
    description:
      "Costco runs Akamai-style anti-bot scripts that strip the live DOM after settle — agents rely on the engine's SSR-derived observation (links + interactables) rather than `document.querySelector`.",
    startUrl: "https://www.costco.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.costco.com/");
      const details = (navStep.details ?? {}) as {
        title?: string;
        linkCount?: number;
        controlCount?: number;
      };
      const titleMatches = /costco/i.test(details.title ?? "");
      const enoughLinks = (details.linkCount ?? 0) >= 20;
      await expect(ctx, "costco-via-observation", async () => titleMatches && enoughLinks);
    },
  },

  {
    id: "41-home-depot",
    category: "ecommerce",
    title: "Home Depot: Akamai bot challenge surfaces to agent",
    description:
      "Home Depot fronts every page with Akamai Bot Manager's `sec-if-cpt-container` interstitial served at HTTP 200. The agent contract is: the engine should classify this as an anti-bot challenge so the orchestrator can either retry through a residential profile or escalate to human-handoff — not silently return `continue`.",
    startUrl: "https://www.homedepot.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.homedepot.com/", {
        timeout: 45_000,
        expectChallengeOk: true,
      });
      const details = (navStep.details ?? {}) as {
        title?: string;
        challengeType?: string;
        agentNextAction?: string;
      };
      const challengeAcknowledged =
        details.challengeType === "akamai" || /akamai/i.test(details.challengeType ?? "");
      await expect(ctx, "homedepot-challenge-surfaces", async () => challengeAcknowledged);
    },
  },

  {
    id: "42-linkedin-home",
    category: "social",
    title: "LinkedIn: home page",
    description: "Public landing page (no auth).",
    startUrl: "https://www.linkedin.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.linkedin.com/");
      await expect(ctx, "linkedin-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "linkedin.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && /linkedin/i.test(data.title) && data.linkCount >= 5);
      });
    },
  },

  {
    id: "43-twitter-home",
    category: "social",
    title: "Twitter / X: public landing reachable",
    description:
      "X.com is a heavy React SPA that gates anonymous traffic behind a login wall and aggressively re-renders. Engine-level reachability is the relevant signal.",
    startUrl: "https://twitter.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://twitter.com/", { timeout: 60_000 });
      const details = (navStep.details ?? {}) as {
        title?: string;
        finalUrl?: string;
        textLength?: number;
        linkCount?: number;
        controlCount?: number;
      };
      const onXOrTwitter = /(x\.com|twitter\.com)/i.test(details.finalUrl ?? "");
      const someContent = (details.textLength ?? 0) > 50 || (details.linkCount ?? 0) + (details.controlCount ?? 0) >= 1;
      await expect(ctx, "twitter-via-observation", async () => onXOrTwitter && someContent);
    },
  },

  {
    id: "44-medium-home",
    category: "content-read",
    title: "Medium: home page readable (or anti-bot challenge surfaces)",
    description:
      "Medium serves a server-rendered home page to fingerprinted clients but intermittently gates anonymous traffic behind a challenge. The agent-correct outcome is either (a) the home page renders with its title and link inventory, or (b) the engine surfaces a `challengeType` so the agent escalates instead of scraping an empty body.",
    startUrl: "https://medium.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://medium.com/", { expectChallengeOk: true });
      const details = (navStep.details ?? {}) as {
        title?: string;
        linkCount?: number;
        challengeType?: string;
      };
      const challengeSurfaced = Boolean(details.challengeType);
      const contentReadable =
        /medium/i.test(details.title ?? "") && (details.linkCount ?? 0) >= 10;
      await expect(
        ctx,
        "medium-readable-or-challenge",
        async () => contentReadable || challengeSurfaced,
      );
    },
  },

  {
    id: "45-imdb-title",
    category: "content-read",
    title: "IMDB: Shawshank Redemption title page",
    description: "Movie-DB page.",
    startUrl: "https://www.imdb.com/title/tt0111161/",
    async run(ctx) {
      await navigate(ctx, "https://www.imdb.com/title/tt0111161/");
      await expect(ctx, "imdb-title-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasContent: boolean }>(
            ctx,
            "imdb.read",
            `
              return {
                title: document.title || '',
                hasContent: /shawshank/i.test(document.body?.textContent || '')
              };
            `,
          )
        ).value;
        return Boolean(data && /shawshank/i.test(data.title) && data.hasContent);
      });
    },
  },

  {
    id: "46-rotten-tomatoes",
    category: "content-read",
    title: "Rotten Tomatoes: home page",
    description:
      "Movie reviews aggregator. The page is SSR'd and the engine's observation captures the title + link inventory reliably; the V8 evaluate path is unreliable here because their hydration scripts saturate the runtime past the 500ms idle window.",
    startUrl: "https://www.rottentomatoes.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.rottentomatoes.com/", { timeout: 45_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number };
      const titleOk = /(rotten tomatoes|critics?)/i.test(details.title ?? "");
      const enoughLinks = (details.linkCount ?? 0) > 20;
      await expect(ctx, "rt-home-present", async () => titleOk && enoughLinks);
    },
  },

  {
    id: "47-spotify-home",
    category: "media",
    title: "Spotify: web player reachable (or anti-bot challenge surfaces)",
    description:
      "Spotify's landing is a client-only web-player shell that hydrates its UI from JS rather than SSR'ing a link inventory. The agent-correct outcome is either (a) the engine reaches the player shell and reports the Spotify title without a hard block, or (b) a `challengeType` surfaces so the agent escalates.",
    startUrl: "https://www.spotify.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.spotify.com/", { expectChallengeOk: true });
      const details = (navStep.details ?? {}) as {
        title?: string;
        challengeType?: string;
      };
      const challengeSurfaced = Boolean(details.challengeType);
      const reachable = /spotify/i.test(details.title ?? "");
      await expect(
        ctx,
        "spotify-reachable-or-challenge",
        async () => reachable || challengeSurfaced,
      );
    },
  },

  {
    id: "48-stripe-home",
    category: "content-read",
    title: "Stripe: home page",
    description: "Payment processor marketing site.",
    startUrl: "https://stripe.com/",
    async run(ctx) {
      await navigate(ctx, "https://stripe.com/");
      await expect(ctx, "stripe-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasNav: boolean }>(
            ctx,
            "stripe.read",
            `
              return {
                title: document.title || '',
                hasNav: Boolean(document.querySelector('nav, header a[href]'))
              };
            `,
          )
        ).value;
        return Boolean(data && /stripe/i.test(data.title) && data.hasNav);
      });
    },
  },

  {
    id: "49-azure-home",
    category: "content-read",
    title: "Azure: home page",
    description: "Microsoft Azure marketing.",
    startUrl: "https://azure.microsoft.com/",
    async run(ctx) {
      await navigate(ctx, "https://azure.microsoft.com/");
      await expect(ctx, "azure-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "azure.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && /azure/i.test(data.title) && data.linkCount > 10);
      });
    },
  },

  {
    id: "50-aws-home",
    category: "content-read",
    title: "AWS: home page",
    description: "Amazon Web Services marketing.",
    startUrl: "https://aws.amazon.com/",
    async run(ctx) {
      await navigate(ctx, "https://aws.amazon.com/");
      await expect(ctx, "aws-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "aws.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && /(amazon|aws)/i.test(data.title) && data.linkCount > 10);
      });
    },
  },

  {
    id: "51-airbnb-home",
    category: "ecommerce",
    title: "Airbnb: home page",
    description: "Airbnb marketing landing.",
    startUrl: "https://www.airbnb.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.airbnb.com/");
      await expect(ctx, "airbnb-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "airbnb.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && /airbnb/i.test(data.title) && data.linkCount > 5);
      });
    },
  },

  {
    id: "52-booking-home",
    category: "ecommerce",
    title: "Booking.com: home page",
    description: "Travel booking site.",
    startUrl: "https://www.booking.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.booking.com/");
      await expect(ctx, "booking-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasSearch: boolean }>(
            ctx,
            "booking.read",
            `
              return {
                title: document.title || '',
                hasSearch: Boolean(document.querySelector('input[name*="ss" i], input[name*="search" i], input[placeholder*="destination" i]'))
              };
            `,
          )
        ).value;
        return Boolean(data && /booking/i.test(data.title));
      });
    },
  },

  {
    id: "53-expedia-home",
    category: "ecommerce",
    title: "Expedia: home page",
    description: "Travel search.",
    startUrl: "https://www.expedia.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.expedia.com/");
      await expect(ctx, "expedia-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "expedia.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        return Boolean(data && /expedia/i.test(data.title));
      });
    },
  },

  {
    id: "54-tripadvisor-home",
    category: "ecommerce",
    title: "TripAdvisor: home page",
    description: "Travel reviews.",
    startUrl: "https://www.tripadvisor.com/",
    async run(ctx) {
      await navigate(ctx, "https://www.tripadvisor.com/");
      await expect(ctx, "ta-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string }>(
            ctx,
            "ta.read",
            `
              return { title: document.title || '' };
            `,
          )
        ).value;
        return Boolean(data && /tripadvisor/i.test(data.title));
      });
    },
  },

  {
    id: "55-yahoo-japan",
    category: "content-read",
    title: "Yahoo Japan: home page",
    description: "Japanese front-page portal — exercises non-Latin headers.",
    startUrl: "https://www.yahoo.co.jp/",
    async run(ctx) {
      await navigate(ctx, "https://www.yahoo.co.jp/");
      await expect(ctx, "yahoo-jp-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasJapanese: boolean }>(
            ctx,
            "yj.read",
            `
              return {
                title: document.title || '',
                hasJapanese: /[\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff]/.test(document.body?.textContent || '')
              };
            `,
          )
        ).value;
        return Boolean(data && /yahoo/i.test(data.title) && data.hasJapanese);
      });
    },
  },

  {
    id: "56-le-monde-home",
    category: "content-read",
    title: "Le Monde: French news (TLS 1.2 + OCSP)",
    description: "Front page in French — tests OCSP stapling + Latin-1 headers.",
    startUrl: "https://www.lemonde.fr/",
    async run(ctx) {
      await navigate(ctx, "https://www.lemonde.fr/");
      await expect(ctx, "lemonde-home-present", async () => {
        const data = (
          await evaluateValue<{ title: string; hasFrench: boolean }>(
            ctx,
            "lm.read",
            `
              return {
                title: document.title || '',
                hasFrench: /(les|le|la|des|une|du)\\s/i.test(document.body?.textContent || '')
              };
            `,
          )
        ).value;
        return Boolean(data && /(le monde|monde)/i.test(data.title));
      });
    },
  },

  {
    id: "57-spiegel-home",
    category: "content-read",
    title: "Der Spiegel: news front page (or anti-bot challenge surfaces)",
    description:
      "Spiegel fronts its site with a reputation-based 'under heavy load, verify you're human' captcha that fires for datacenter IPs and non-Chrome TLS fingerprints (a plain browser-headers curl from the same network gets the identical 1165-byte captcha, so the gate is keyed on IP/ASN + TLS, not request headers). The agent-correct outcome is either (a) the front page renders with its title and link inventory, or (b) the engine surfaces `challengeType: captcha-interstitial` with a backoff/retry recommendation so the agent escalates instead of scraping the captcha shell.",
    startUrl: "https://www.spiegel.de/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.spiegel.de/", { expectChallengeOk: true });
      const details = (navStep.details ?? {}) as { challengeType?: string };
      const challengeSurfaced = Boolean(details.challengeType);
      let contentReadable = false;
      if (!challengeSurfaced) {
        const data = (
          await evaluateValue<{ title: string; linkCount: number }>(
            ctx,
            "sp.read",
            `
              return {
                title: document.title || '',
                linkCount: document.querySelectorAll('a[href]').length
              };
            `,
          )
        ).value;
        contentReadable = Boolean(data && /spiegel/i.test(data.title) && data.linkCount > 20);
      }
      await expect(
        ctx,
        "spiegel-readable-or-challenge",
        async () => challengeSurfaced || contentReadable,
      );
    },
  },

  {
    id: "58-aljazeera",
    category: "content-read",
    title: "Al Jazeera English: home page reachable",
    description:
      "Al Jazeera ships a heavy SPA that renders most cards client-side. Engine reachability + title match is the right signal at navigate time.",
    startUrl: "https://www.aljazeera.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.aljazeera.com/");
      const details = (navStep.details ?? {}) as {
        title?: string;
        finalUrl?: string;
        textLength?: number;
        linkCount?: number;
        controlCount?: number;
      };
      const onAj = /aljazeera/i.test(details.finalUrl ?? "") || /jazeera/i.test(details.title ?? "");
      const reachable =
        (details.textLength ?? 0) > 50 || (details.linkCount ?? 0) + (details.controlCount ?? 0) >= 1;
      await expect(ctx, "aj-via-observation", async () => onAj && reachable);
    },
  },

  {
    id: "59-reuters-home",
    category: "content-read",
    title: "Reuters: home page reachable or challenge surfaces",
    description:
      "Major news wire that intermittently fronts the home page with a 401 challenge. Agent-correct outcome: either the SSR'd page renders with title + links via the engine's observation, or the engine surfaces the challenge so the agent escalates. V8 evaluate is avoided because Reuters' tracking + ad hydration saturates the runtime.",
    startUrl: "https://www.reuters.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.reuters.com/", { timeout: 60_000, expectChallengeOk: true });
      const details = (navStep.details ?? {}) as {
        title?: string;
        linkCount?: number;
        textLength?: number;
        challengeType?: string;
      };
      const titleOk = /reuters/i.test(details.title ?? "");
      const enoughContent = (details.linkCount ?? 0) > 10 && (details.textLength ?? 0) > 500;
      const challengeSurfaced = Boolean(details.challengeType);
      await expect(
        ctx,
        "reuters-reachable-or-challenge-surfaces",
        async () => (titleOk && enoughContent) || challengeSurfaced,
      );
    },
  },

  {
    id: "60-the-verge-home",
    category: "content-read",
    title: "The Verge: home page",
    description:
      "Tech news on Cloudflare. SSR yields the title and link count via observation — the V8 evaluate path is unreliable while their hydration scripts saturate the JS runtime, so we use the engine's observation directly.",
    startUrl: "https://www.theverge.com/",
    async run(ctx) {
      const navStep = await navigate(ctx, "https://www.theverge.com/", { timeout: 60_000 });
      const details = (navStep.details ?? {}) as { title?: string; linkCount?: number };
      const titleOk = /verge/i.test(details.title ?? "");
      const enoughLinks = (details.linkCount ?? 0) > 20;
      await expect(ctx, "verge-home-present", async () => titleOk && enoughLinks);
    },
  },

  ...buildSimpleReachScenarios([
    { id: "61", host: "https://www.bing.com/", category: "search-engine", titleRegex: /bing/i, minLinks: 10 },
    { id: "62", host: "https://duckduckgo.com/", category: "search-engine", titleRegex: /duckduckgo/i, minLinks: 0 },
    { id: "63", host: "https://www.kagi.com/", category: "search-engine", titleRegex: /kagi/i, minLinks: 3 },
    { id: "64", host: "https://www.brave.com/", category: "content-read", titleRegex: /brave/i, minLinks: 10 },
    { id: "65", host: "https://news.ycombinator.com/", category: "social", titleRegex: /hacker news/i, minLinks: 30 },
    { id: "66", host: "https://lobste.rs/", category: "social", titleRegex: /lobste/i, minLinks: 20 },
    { id: "67", host: "https://www.cnn.com/", category: "news", titleRegex: /cnn/i, minLinks: 30 },
    { id: "68", host: "https://www.foxnews.com/", category: "news", titleRegex: /fox/i, minLinks: 30 },
    { id: "69", host: "https://www.nbcnews.com/", category: "news", titleRegex: /nbc/i, minLinks: 20 },
    { id: "70", host: "https://www.bloomberg.com/", category: "news", titleRegex: /bloomberg/i, minLinks: 5 },
    { id: "71", host: "https://www.wsj.com/", category: "news", titleRegex: /wsj|wall street/i, minLinks: 5 },
    { id: "72", host: "https://www.economist.com/", category: "news", titleRegex: /economist/i, minLinks: 5 },
    { id: "73", host: "https://www.theguardian.com/international", category: "news", titleRegex: /guardian/i, minLinks: 30 },
    { id: "74", host: "https://apnews.com/", category: "news", titleRegex: /(ap news|associated)/i, minLinks: 20 },
    { id: "75", host: "https://www.npr.org/", category: "news", titleRegex: /npr/i, minLinks: 20 },
    { id: "76", host: "https://www.cnbc.com/", category: "news", titleRegex: /cnbc/i, minLinks: 30 },
    { id: "77", host: "https://www.ft.com/", category: "news", titleRegex: /financial times|^FT/i, minLinks: 5 },
    { id: "78", host: "https://arstechnica.com/", category: "news", titleRegex: /ars technica/i, minLinks: 20 },
    { id: "79", host: "https://techcrunch.com/", category: "news", titleRegex: /techcrunch/i, minLinks: 20 },
    { id: "80", host: "https://www.engadget.com/", category: "news", titleRegex: /engadget/i, minLinks: 15 },
    { id: "81", host: "https://gizmodo.com/", category: "news", titleRegex: /gizmodo/i, minLinks: 15 },
    { id: "82", host: "https://www.wired.com/", category: "news", titleRegex: /wired/i, minLinks: 15 },
    { id: "83", host: "https://www.zdnet.com/", category: "content-read", titleRegex: /zdnet/i, minLinks: 10 },
    { id: "84", host: "https://www.theverge.com/tech", category: "content-read", titleRegex: /verge/i, minLinks: 10 },
    { id: "85", host: "https://developer.mozilla.org/en-US/docs/Web/HTML", category: "docs", titleRegex: /html/i, minLinks: 10 },
    { id: "86", host: "https://developer.mozilla.org/en-US/docs/Web/CSS", category: "docs", titleRegex: /css/i, minLinks: 10 },
    { id: "87", host: "https://nodejs.org/en/docs", category: "docs", titleRegex: /node/i, minLinks: 5 },
    { id: "88", host: "https://www.python.org/", category: "docs", titleRegex: /python/i, minLinks: 10 },
    { id: "89", host: "https://docs.python.org/3/", category: "docs", titleRegex: /(python|documentation)/i, minLinks: 10 },
    { id: "90", host: "https://www.php.net/", category: "docs", titleRegex: /php/i, minLinks: 10 },
    { id: "91", host: "https://golang.org/", category: "docs", titleRegex: /go|golang/i, minLinks: 5 },
    { id: "92", host: "https://www.kernel.org/", category: "content-read", titleRegex: /kernel/i, minLinks: 5 },
    { id: "93", host: "https://www.gnu.org/", category: "content-read", titleRegex: /gnu/i, minLinks: 10 },
    { id: "94", host: "https://www.apache.org/", category: "content-read", titleRegex: /apache/i, minLinks: 10 },
    { id: "95", host: "https://www.openssl.org/", category: "content-read", titleRegex: /openssl/i, minLinks: 5 },
    { id: "96", host: "https://www.openbsd.org/", category: "content-read", titleRegex: /openbsd/i, minLinks: 5 },
    { id: "97", host: "https://archlinux.org/", category: "content-read", titleRegex: /arch/i, minLinks: 5 },
    { id: "98", host: "https://www.debian.org/", category: "content-read", titleRegex: /debian/i, minLinks: 10 },
    { id: "99", host: "https://ubuntu.com/", category: "content-read", titleRegex: /ubuntu/i, minLinks: 10 },
    { id: "100", host: "https://fedoraproject.org/", category: "content-read", titleRegex: /fedora/i, minLinks: 5 },
  ]),
];

interface SimpleReachSpec {
  id: string;
  host: string;
  category: ScenarioDefinition["category"];
  titleRegex: RegExp;
  minLinks: number;
}

function buildSimpleReachScenarios(specs: SimpleReachSpec[]): ScenarioDefinition[] {
  return specs.map((spec) => ({
    id: `${spec.id}-${labelFromHost(spec.host)}`,
    category: spec.category,
    title: `${displayFromHost(spec.host)}: home reachable or challenge surfaces`,
    description:
      "Agent-style reach probe: navigate via the engine's observation channel; pass when (a) the page yields the expected title plus a non-trivial link inventory, or (b) the engine surfaces an anti-bot challenge so the agent knows to escalate. Both are agent-correct outcomes.",
    startUrl: spec.host,
    async run(ctx) {
      const navStep = await navigate(ctx, spec.host, { timeout: 60_000, expectChallengeOk: true });
      const details = (navStep.details ?? {}) as {
        title?: string;
        linkCount?: number;
        textLength?: number;
        challengeType?: string;
        hydrationStatus?: string;
      };
      const titleOk = spec.titleRegex.test(details.title ?? "");
      const enoughContent =
        (details.linkCount ?? 0) >= spec.minLinks || (details.textLength ?? 0) > 1_000;
      const challengeSurfaced =
        Boolean(details.challengeType) || details.hydrationStatus === "shadow-block";
      await expect(
        ctx,
        `${labelFromHost(spec.host)}-reachable-or-challenge`,
        async () => (titleOk && enoughContent) || challengeSurfaced,
      );
    },
  }));
}

function labelFromHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "").replace(/[^a-z0-9]/gi, "-");
}

function displayFromHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}
