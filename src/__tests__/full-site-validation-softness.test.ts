import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function findBlockEnd(source: string, start: number): number {
  const open = source.indexOf("{", start);
  expect(open, "Expected Tier 8 describe block to have a body").toBeGreaterThanOrEqual(0);

  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = open; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];

    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }

  throw new Error("Could not find end of Tier 8 describe block");
}

describe("full-site-validation strictness guard", () => {
  it("keeps high-traffic FSV content-reach tests strict", () => {
    const source = readFileSync(new URL("./full-site-validation.test.ts", import.meta.url), "utf8");
    for (const [label, url] of [
      ["Etsy search", "https://www.etsy.com/search?q=ceramic+mug"],
      ["Stack Overflow tagged questions", "https://stackoverflow.com/questions/tagged/javascript"],
      ["Reddit programming", "https://www.reddit.com/r/programming/"],
    ] as const) {
      const loadIndex = source.indexOf(`loadSite("${url}"`);
      expect(loadIndex, `Expected ${label} to remain in full-site-validation`).toBeGreaterThanOrEqual(0);
      const testBody = source.slice(loadIndex, source.indexOf("} finally", loadIndex));
      expect(testBody, `${label} must fail on interstitials instead of soft-passing known challenges`).toContain(
        "expectStrictlyAccessible(site)",
      );
      expect(testBody, `${label} must assert content-specific selectors`).toContain(
        "expectAccessibleWithContent(",
      );
      expect(testBody, `${label} must not keep legacy soft-return syntax`).not.toContain(
        "if (!expectStrictlyAccessible(site)) return",
      );
      expect(testBody, `${label} must not use the challenge-aware Tier 8 helper`).not.toContain(
        "expectAccessibleWithContentOrKnownChallenge",
      );
    }
  });

  it("keeps eBay focused validation on bounded deterministic seed fallback", () => {
    const source = readFileSync(new URL("./full-site-validation.test.ts", import.meta.url), "utf8");
    const loadIndex = source.indexOf('loadSite("https://www.ebay.com/sch/i.html?_nkw=headphones"');
    expect(loadIndex, "Expected focused eBay FSV case to remain present").toBeGreaterThanOrEqual(0);
    const testBody = source.slice(loadIndex, source.indexOf("} finally", loadIndex));
    expect(testBody).toContain("seed: 0");
    expect(testBody).toContain("seedFallback: [1]");
    expect(testBody).toContain("expectStrictlyAccessible(site)");
    expect(testBody).toContain("expectAccessibleWithContent(");
    expect(testBody).toContain(".srp-results .s-item");
    expect(testBody).not.toContain("if (!expectStrictlyAccessible(site)) return");
  });

  it("keeps Chart.js validation focused on Vue-mounted controls, not canvas alone", () => {
    const source = readFileSync(new URL("./full-site-validation.test.ts", import.meta.url), "utf8");
    const loadIndex = source.indexOf('loadSite("https://www.chartjs.org/docs/latest/samples/bar/vertical.html"');
    expect(loadIndex, "Expected focused Chart.js FSV case to remain present").toBeGreaterThanOrEqual(0);
    const testBody = source.slice(loadIndex, source.indexOf("} finally", loadIndex));
    for (const marker of [
      "keepScripts: true",
      "scriptTimeout: 15_000",
      'document.querySelectorAll(".chart-action").length',
      'document.querySelectorAll(".code-editor-tab").length',
      "chart?.data?.datasets?.length",
      "expect(details.actionCount).toBeGreaterThanOrEqual(5)",
      "expect(details.tabCount).toBeGreaterThanOrEqual(3)",
      "expect(details.datasetCount).toBeGreaterThanOrEqual(2)",
    ]) {
      expect(testBody, `Chart.js FSV should keep marker: ${marker}`).toContain(marker);
    }
  });

  it("does not reintroduce legacy soft-return phrasing for strict FSV cases", () => {
    const source = readFileSync(new URL("./full-site-validation.test.ts", import.meta.url), "utf8");
    expect(source).not.toContain("if (!expectStrictlyAccessible(site)) return");
    expect(source).not.toContain("if (!expectBlockedOrAccessible(site)) return");
    expect(source).not.toContain("expectBlockedOrAccessible(site)");
  });

  it("keeps challenge-soft assertions scoped to the anti-bot-heavy tier", () => {
    const source = readFileSync(new URL("./full-site-validation.test.ts", import.meta.url), "utf8");
    const tier8Start = source.indexOf('describe("Tier 8: Anti-bot heavy"');
    expect(tier8Start, "Expected full-site-validation to keep an explicit Tier 8 anti-bot block").toBeGreaterThanOrEqual(0);
    const tier8End = findBlockEnd(source, tier8Start);

    const calls = Array.from(
      source.matchAll(/expectAccessibleWithContentOrKnownChallenge\s*\(/g),
      (match) => match.index ?? -1,
    );
    expect(calls.length, "Expected Tier 8 to keep explicit challenge-aware coverage").toBeGreaterThan(0);

    for (const index of calls) {
      expect(
        index >= tier8Start && index <= tier8End,
        "Challenge-aware FSV assertions must stay inside Tier 8; use strict expectAccessibleWithContent elsewhere",
      ).toBe(true);
    }
  });

  it("keeps same-session recovery delegated to the native bounded recover endpoint", () => {
    const source = readFileSync(new URL("./live-site-helpers.ts", import.meta.url), "utf8");

    expect(source, "Live-site recovery should use NativeRuntime.recover/page.recover").toContain(
      "runtime.recover({",
    );
    expect(source, "Successful recovery observations must replace the blocked attempt").toContain(
      "siteWithRecoveredObservation(site, recovered.observation",
    );
    expect(source, "Recovery should pay for only one final post-retry observation").toContain(
      "includeObservation: true",
    );
    expect(
      source,
      "Live-site helpers should not reintroduce a manual observation-per-retry navigation loop",
    ).not.toContain("retryNavigation");
    expect(source, "Live-site status probes should use compact document-only network logs").toContain(
      "getNavigationNetworkLog(runtime)",
    );
    expect(source, "Live-site status probes should avoid network bodies").toContain(
      "includeBodies: false",
    );
    expect(source, "Live-site status probes should filter to document entries").toContain(
      "resourceType: \"document\"",
    );
  });
});
