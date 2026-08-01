import { describe, expect, it } from "vitest";
import { CookieJar } from "../browser/cookies.js";
import type { LoadedSite, SiteLoadAttempt } from "./live-site-helpers.js";
import {
  classifyLoadedDocument,
  expectAccessibleWithContent,
  shouldStopSeedFallback,
  siteWithPriorLoadAttempts,
  siteWithRecoveredObservation,
} from "./live-site-helpers.js";

function blockedAttempt(seed: number, sameSessionRetry: number): SiteLoadAttempt {
  return {
    seed,
    sameSessionRetry,
    status: 403,
    finalUrl: "https://www.etsy.com/search?q=ceramic+mug",
    blocked: true,
    challengeType: "datadome",
    title: "etsy.com",
    textLength: 43,
    linkCount: 0,
    diagnostics: {
      challenge: {
        detected: true,
        type: "datadome",
        status: 403,
        recommendedAction: "human-handoff",
        handoff: "human-or-external-solver",
      },
      agentNext: {
        action: "human-handoff",
      },
    },
    challengeHandoff: {
      handoff: {
        required: true,
        kind: "human",
        visualIncluded: false,
        resumeHint: "after-human-review-call-page-observe-or-page-retry",
      },
    },
    documentHints: {
      setCookieCount: 2,
      acceptChCount: 1,
      server: "DataDome",
      cacheStatus: "MISS",
      challengeUrlType: "none",
    },
  };
}

function retryableEbayAttempt(seed: number, sameSessionRetry: number): SiteLoadAttempt {
  return {
    seed,
    sameSessionRetry,
    status: 200,
    finalUrl: "https://www.ebay.com/splashui/challenge?ap=1",
    blocked: true,
    challengeType: "akamai",
    title: "Checking your browser",
    textLength: 0,
    linkCount: 0,
    diagnostics: {
      challenge: {
        detected: true,
        type: "akamai",
        status: 200,
        retryable: true,
        recommendedAction: "backoff-retry",
      },
      agentNext: {
        action: "backoff-retry",
        retryable: true,
      },
    },
  };
}

describe("live-site helper summaries", () => {
  it("classifies native-detected interstitials even when HTML markers are weak", () => {
    const classification = classifyLoadedDocument(
      200,
      "<main><h1>Checking your browser</h1><a href='/help'>help</a></main>",
      "Checking your browser",
      {
        challenge: {
          detected: true,
          type: "akamai",
          status: 200,
          retryable: true,
          recommendedAction: "backoff-retry",
          contentUsable: false,
        },
        agentNext: {
          action: "backoff-retry",
          challengeType: "akamai",
          retryable: true,
          contentUsable: false,
        },
      },
    );

    expect(classification).toEqual({
      blocked: true,
      challengeType: "akamai",
    });
  });

  it("keeps native-continued content accessible despite stale challenge metadata", () => {
    const classification = classifyLoadedDocument(
      200,
      "<main><h1>Products</h1><a href='/item/1'>item</a></main>",
      "Products",
      {
        challenge: {
          detected: true,
          type: "akamai",
          status: 200,
          recommendedAction: "backoff-retry",
          contentUsable: true,
        },
        agentNext: {
          action: "continue",
          contentUsable: true,
        },
      },
    );

    expect(classification).toEqual({
      blocked: false,
      challengeType: "none",
    });
  });

  it("groups repeated blocked attempts while preserving handoff evidence", async () => {
    const site: LoadedSite = {
      runtime: {} as LoadedSite["runtime"],
      status: 403,
      finalUrl: "https://www.etsy.com/search?q=ceramic+mug",
      rawHtml: "<html>verify you are human</html>",
      html: "<html>verify you are human</html>",
      challengeType: "datadome",
      blocked: true,
      documentSource: "native-runtime",
      initialChallengeType: "datadome",
      finalChallengeType: "datadome",
      challengeSolved: false,
      snapshot: {} as LoadedSite["snapshot"],
      cookieJar: new CookieJar(),
      loadAttempts: [
        blockedAttempt(0, 0),
        blockedAttempt(0, 1),
        blockedAttempt(1, 0),
        blockedAttempt(1, 1),
      ],
    };

    let message = "";
    try {
      await expectAccessibleWithContent(site, ["[data-listing-id]"]);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("seeds=0,1 retries=0,1 count=4");
    expect(message).toContain("handoff=required:true/kind:human/visual:false");
    expect(message.match(/status=403/g)).toHaveLength(1);
  });

  it("stops seed fallback on explicit non-retryable human handoff", () => {
    expect(shouldStopSeedFallback({
      blocked: true,
      diagnostics: {
        challenge: {
          detected: true,
          type: "datadome",
          requiresHuman: true,
          retryable: false,
          recommendedAction: "human-handoff",
        },
        agentNext: {
          action: "human-handoff",
          retryable: false,
        },
      },
      challengeHandoff: {
        handoff: {
          required: true,
          kind: "human",
        },
      },
    })).toBe(true);
  });

  it("continues seed fallback for retryable interstitials", () => {
    expect(shouldStopSeedFallback({
      blocked: true,
      diagnostics: {
        challenge: {
          detected: true,
          type: "akamai",
          requiresHuman: false,
          retryable: true,
          recommendedAction: "backoff-retry",
        },
        agentNext: {
          action: "backoff-retry",
          retryable: true,
        },
      },
    })).toBe(false);
  });

  it("aggregates deterministic seed fallback attempts without hiding the final session", () => {
    const recoveredSite: LoadedSite = {
      runtime: { close: async () => undefined } as LoadedSite["runtime"],
      status: 200,
      finalUrl: "https://www.ebay.com/sch/i.html?_nkw=headphones",
      rawHtml: "<main><a href='/itm/1'>listing one</a></main>",
      html: "<main><a href='/itm/1'>listing one</a></main>",
      challengeType: "none",
      blocked: false,
      documentSource: "native-runtime",
      initialChallengeType: "none",
      finalChallengeType: "none",
      challengeSolved: true,
      snapshot: {
        title: "headphones for sale",
        text: "headphones listing one",
        html: "<main><a href='/itm/1'>listing one</a></main>",
        links: [{ text: "listing one", href: "/itm/1", selector: "main a" }],
        forms: [],
        meta: {},
        interactables: [],
      },
      cookieJar: new CookieJar(),
      loadAttempts: [{
        seed: 1,
        sameSessionRetry: 0,
        status: 200,
        finalUrl: "https://www.ebay.com/sch/i.html?_nkw=headphones",
        blocked: false,
        challengeType: "none",
      }],
    };

    const aggregated = siteWithPriorLoadAttempts(recoveredSite, [
      retryableEbayAttempt(0, 0),
      retryableEbayAttempt(0, 1),
    ]);

    expect(aggregated.blocked).toBe(false);
    expect(aggregated.initialChallengeType).toBe("akamai");
    expect(aggregated.finalChallengeType).toBe("none");
    expect(aggregated.loadAttempts?.map((attempt) => attempt.seed)).toEqual([0, 0, 1]);
    expect(aggregated.loadAttempts?.at(-1)).toMatchObject({
      seed: 1,
      blocked: false,
      challengeType: "none",
    });
  });

  it("promotes a successful same-session recovery observation to returned content", () => {
    const blockedSite: LoadedSite = {
      runtime: {} as LoadedSite["runtime"],
      status: 200,
      finalUrl: "https://www.ebay.com/splashui/challenge?ap=1",
      rawHtml: "<html><title>Checking your browser</title><script>pageName:'challengeGet'</script></html>",
      html: "<html><title>Checking your browser</title><script>pageName:'challengeGet'</script></html>",
      challengeType: "akamai",
      blocked: true,
      documentSource: "native-runtime",
      initialChallengeType: "akamai",
      finalChallengeType: "akamai",
      challengeSolved: false,
      snapshot: {
        title: "Checking your browser",
        text: "",
        html: "",
        links: [],
        forms: [],
        meta: {},
        interactables: [],
      },
      cookieJar: new CookieJar(),
      loadAttempts: [{
        seed: 0,
        sameSessionRetry: 0,
        status: 200,
        finalUrl: "https://www.ebay.com/splashui/challenge?ap=1",
        blocked: true,
        challengeType: "akamai",
      }],
    };

    const recovered = siteWithRecoveredObservation(blockedSite, {
      url: "https://www.ebay.com/sch/i.html?_nkw=headphones",
      title: "headphones for sale",
      extraction: {
        title: "headphones for sale",
        text: "headphones listing one listing two",
        html: "<main><a href='/itm/1'>listing one</a><button>Buy</button></main>",
        links: [{ text: "listing one", href: "/itm/1", selector: "main a" }],
        forms: [],
        meta: {},
        interactables: [{
          type: "button",
          text: "Buy",
          selector: "main button",
          attributes: {},
        }],
      },
    }, {
      status: 200,
      finalUrl: "https://www.ebay.com/sch/i.html?_nkw=headphones",
      sameSessionRetry: 1,
      diagnostics: {
        agentNext: { action: "continue", contentUsable: true },
        challenge: null,
      },
    });

    expect(recovered.blocked).toBe(false);
    expect(recovered.challengeSolved).toBe(true);
    expect(recovered.finalChallengeType).toBe("none");
    expect(recovered.snapshot.links).toHaveLength(1);
    expect(recovered.loadAttempts).toHaveLength(2);
    expect(recovered.loadAttempts?.[1]).toMatchObject({
      sameSessionRetry: 1,
      status: 200,
      blocked: false,
      challengeType: "none",
    });
    expect(recovered.challengeHandoff).toBeUndefined();
  });
});
