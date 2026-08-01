/**
 * Track F — agent-flow integration tests.
 *
 * These exercise the things an LLM agent would actually do on a live
 * site: navigate to URLs, click links, fill forms, scroll the page,
 * do multi-step interactions. They go beyond `full-site-validation`
 * (which mostly proves that pages *render*) and `antibot-interaction`
 * (which proves anti-bot sites don't block first paint).
 *
 * Convention reminder: the runtime wraps every evaluate expression as
 * `(async () => { ${expr} })()`. Callers must write `return X` to
 * surface a value, mirroring the TS PageRuntime evaluate contract.
 */
import { describe, it, expect } from "vitest";
import {
  loadSite,
  evaluate,
  findFirstSelector,
  fillAndVerify,
  expectAccessibleWithContent,
} from "./live-site-helpers.js";

const FLOW_TIMEOUT = 90_000;

describe("Track F: agent flows on live sites", () => {
  describe("navigation: cross-page session reuse via runtime.load", () => {
    it(
      "Wikipedia → second navigate switches the document",
      async () => {
        const site = await loadSite("https://en.wikipedia.org/wiki/Web_browser");
        await expectAccessibleWithContent(site, ["a", "p"], 1);

        const before = await evaluate<string>(
          site.runtime,
          "return String(document.location.href);",
        );
        expect(before).toContain("Web_browser");

        // Reuse the same NativeRuntime/session: a second load() should
        // call page.navigate, NOT spin up a new session. The agent
        // contract: an open session can navigate any number of times.
        await site.runtime.load({
          html: "",
          url: "https://en.wikipedia.org/wiki/Main_Page",
          profile: site.snapshot as never as Parameters<typeof site.runtime.load>[0]["profile"],
          cookieJar: site.cookieJar,
          timeout: 25_000,
          scriptTimeout: 0,
        });

        const after = await evaluate<string>(
          site.runtime,
          "return String(document.location.href);",
        );
        expect(after).toContain("Main_Page");
        expect(after).not.toBe(before);

        const title = await evaluate<string>(site.runtime, "return String(document.title);");
        expect(title).toMatch(/wikipedia/i);
      },
      FLOW_TIMEOUT,
    );

    it(
      "Hacker News — first headline anchor exposes an http(s) target",
      async () => {
        const site = await loadSite("https://news.ycombinator.com/");
        await expectAccessibleWithContent(site, ["span.titleline > a", ".athing"], 5);

        const headlineSelector = await findFirstSelector(site.runtime, [
          "span.titleline > a",
          ".athing .title a",
        ]);
        expect(headlineSelector).toBeTruthy();

        const targetHref = await evaluate<string | null>(
          site.runtime,
          `return document.querySelector(${JSON.stringify(headlineSelector!)})?.href ?? null;`,
        );
        expect(targetHref).toBeTruthy();
        expect(targetHref!.startsWith("http")).toBe(true);
      },
      FLOW_TIMEOUT,
    );
  });

  describe("forms: type into a search field, observe value persists", () => {
    it(
      "DuckDuckGo HTML — fill 'q' field, value sticks",
      async () => {
        const site = await loadSite("https://html.duckduckgo.com/html/");
        await expectAccessibleWithContent(site, ["input[name='q']", "form"], 1);

        await fillAndVerify(
          site.runtime,
          ["input[name='q']", "input#search_form_input_homepage"],
          "claude code anthropic",
        );

        const value = await evaluate<string>(
          site.runtime,
          "return document.querySelector('input[name=\"q\"]')?.value ?? '';",
        );
        expect(value).toBe("claude code anthropic");

        const formCount = await evaluate<number>(
          site.runtime,
          "return Number(document.querySelectorAll('form').length);",
        );
        expect(formCount).toBeGreaterThan(0);
      },
      FLOW_TIMEOUT,
    );

    it(
      "Wikipedia — fill the article-search input",
      async () => {
        const site = await loadSite("https://en.wikipedia.org/wiki/Main_Page");
        await expectAccessibleWithContent(site, ["input[name='search']", "#searchInput"], 1);

        await fillAndVerify(
          site.runtime,
          ["input[name='search']", "#searchInput", "input[type='search']"],
          "Anthropic",
        );

        const value = await evaluate<string>(
          site.runtime,
          `return document.querySelector('input[name="search"]')?.value
              ?? document.querySelector('#searchInput')?.value
              ?? '';`,
        );
        expect(value).toBe("Anthropic");
      },
      FLOW_TIMEOUT,
    );
  });

  describe("scrolling: scroll the page, observe new geometry", () => {
    it(
      "Wikipedia long article — scrollTo(0, 4000) advances scrollY",
      async () => {
        const site = await loadSite("https://en.wikipedia.org/wiki/JavaScript");
        await expectAccessibleWithContent(site, ["p", "section"], 5);

        const beforeY = await evaluate<number>(
          site.runtime,
          "return Number(window.scrollY ?? 0);",
        );
        expect(beforeY).toBe(0);

        await site.runtime.render({
          scriptTimeout: 0,
          evaluation: { expression: "window.scrollTo(0, 4000); return window.scrollY;" },
          skipExtraction: true,
        });

        const afterY = await evaluate<number>(
          site.runtime,
          "return Number(window.scrollY ?? 0);",
        );
        expect(afterY).toBeGreaterThan(beforeY);
      },
      FLOW_TIMEOUT,
    );

    it(
      "Wikipedia — incremental scroll moves geometry monotonically",
      async () => {
        const site = await loadSite("https://en.wikipedia.org/wiki/JavaScript");
        await expectAccessibleWithContent(site, ["p", "section"], 5);

        const samples: number[] = [];
        for (const offset of [0, 1500, 3000, 4500]) {
          await site.runtime.render({
            scriptTimeout: 0,
            evaluation: {
              expression: `window.scrollTo(0, ${offset}); return window.scrollY;`,
            },
            skipExtraction: true,
          });
          const y = await evaluate<number>(
            site.runtime,
            "return Number(window.scrollY ?? 0);",
          );
          samples.push(y);
        }
        // Each successive sample must be >= the previous (monotone).
        for (let i = 1; i < samples.length; i++) {
          expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]!);
        }
        // And the last must be strictly greater than the first.
        expect(samples[samples.length - 1]).toBeGreaterThan(samples[0]!);
      },
      FLOW_TIMEOUT,
    );
  });

  describe("multi-step: navigate → enumerate → readback", () => {
    it(
      "Hacker News — count >= 10 stories on the front page",
      async () => {
        const site = await loadSite("https://news.ycombinator.com/news");
        await expectAccessibleWithContent(site, [".athing", "tr.athing"], 10);

        const storyCount = await evaluate<number>(
          site.runtime,
          "return Number(document.querySelectorAll('.athing').length);",
        );
        expect(storyCount).toBeGreaterThanOrEqual(10);

        const navHref = await evaluate<string | null>(
          site.runtime,
          `return document.querySelector('a[href="newest"], a[href="submit"]')?.getAttribute('href') ?? null;`,
        );
        expect(navHref).toBeTruthy();
      },
      FLOW_TIMEOUT,
    );

    it(
      "GitHub home — anchors and inputs both present",
      async () => {
        const site = await loadSite("https://github.com/");
        await expectAccessibleWithContent(site, ["a", "input", "form"], 5);

        const linkCount = await evaluate<number>(
          site.runtime,
          "return Number(document.querySelectorAll('a').length);",
        );
        expect(linkCount).toBeGreaterThan(5);

        // GitHub renders inputs in the header (signup, search, etc.)
        // The exact label varies for logged-in vs logged-out, so we
        // accept any input presence.
        const inputCount = await evaluate<number>(
          site.runtime,
          "return Number(document.querySelectorAll('input').length);",
        );
        expect(inputCount).toBeGreaterThan(0);
      },
      FLOW_TIMEOUT,
    );
  });

  describe("interactables: page.observe surfaces click targets", () => {
    it(
      "Wikipedia — observation lists at least one input/button/link",
      async () => {
        const site = await loadSite("https://en.wikipedia.org/wiki/Main_Page");
        const interactables = site.snapshot.interactables ?? [];
        expect(interactables.length).toBeGreaterThan(0);
      },
      FLOW_TIMEOUT,
    );
  });
});
