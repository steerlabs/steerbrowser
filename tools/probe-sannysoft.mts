/**
 * Fetch bot.sannysoft.com through our stack and parse out its 57
 * per-check pass/fail results. Pure HTML DOM scrape — no API.
 *
 * Sannysoft is the canonical headless-detection benchmark: each row
 * has a green `ok` or red `fail` badge. Count passes → compare to
 * browser-patches audit baseline (57/57).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(1);
const jar = new CookieJar();

const r = await chromeFetch("https://bot.sannysoft.com/", {
  profile, cookieJar: jar, timeout: 30_000,
});
const html = await r.response.text();
console.log("sannysoft status:", r.response.status, "html length:", html.length);

// Sannysoft encodes results client-side JS. Execute it via renderPage.
const rendered = await renderPage({
  html,
  url: "https://bot.sannysoft.com/",
  profile,
  cookieJar: jar,
  timeout: 30_000,
  scriptTimeout: 20_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      // Wait briefly for tests to run
      await new Promise((r) => setTimeout(r, 2000));
      const results = { passed: [], failed: [], unknown: [] };
      document.querySelectorAll("tr").forEach((row) => {
        const cells = row.querySelectorAll("td");
        if (cells.length < 2) return;
        const name = (cells[0].textContent || "").trim();
        // Each result cell in sannysoft uses <span class="passed">...</span>
        // or "failed". Sniff on class, text, and color.
        const verdictCell = cells[1];
        const span = verdictCell.querySelector("span");
        const cls = ((span?.className || verdictCell.className) || "").toLowerCase();
        const text = (verdictCell.textContent || "").trim().toLowerCase();
        let bucket = "unknown";
        if (cls.includes("passed") || text.includes("passed") || text === "ok") bucket = "passed";
        else if (cls.includes("failed") || text.includes("failed") || text.includes("present")) bucket = "failed";
        else if (text.includes("missing")) bucket = "failed";
        if (!name) return;
        results[bucket].push({ name, verdict: text.slice(0, 60) });
      });
      // Also dump the raw plugins-type-result cell + run the exact
      // test inside the same VM realm as sannysoft's scripts.
      const pluginsCell = document.getElementById("plugins-type-result");
      const debug = {};
      try {
        debug.pluginArrayDefined = typeof PluginArray;
        debug.pluginsLength = navigator.plugins.length;
        debug.pluginsInstanceofPluginArray = navigator.plugins instanceof PluginArray;
        debug.plugins0Exists = !!navigator.plugins[0];
        debug.plugins0toString = navigator.plugins[0]?.toString();
        debug.conditionFailsAt_1 = !(navigator.plugins instanceof PluginArray);
        debug.conditionFailsAt_2 = navigator.plugins.length === 0;
        debug.conditionFailsAt_3 = window.navigator.plugins[0].toString() !== '[object Plugin]';
        debug.overall = debug.conditionFailsAt_1 || debug.conditionFailsAt_2 || debug.conditionFailsAt_3;
      } catch (e) {
        debug.threw = String(e);
      }
      return {
        title: document.title,
        totalRows: document.querySelectorAll("tr").length,
        passed_count: results.passed.length,
        failed_count: results.failed.length,
        unknown_count: results.unknown.length,
        failed: results.failed,
        sample_passed: results.passed.slice(0, 5),
        sample_unknown: results.unknown.slice(0, 5),
        pluginsCell_className: pluginsCell?.className,
        pluginsCell_innerText: pluginsCell?.textContent?.trim(),
        debug,
      };
    `,
    timeout: 30_000,
  },
});
console.log(JSON.stringify((rendered as any).evaluationResult, null, 2));
process.exit(0);
