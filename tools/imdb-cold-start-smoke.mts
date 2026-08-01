/**
 * IMDB cold-start smoke. Each run spawns a fresh process-targets layer
 * (we kill the server in between to mimic "cold") and drives Playwright
 * via `connectOverCDP` against our native server.
 *
 * The recipe shadows what an LLM agent hitting `page.goto` would do:
 * navigate, read title, find the "Featured today" heading, dump body
 * length. We don't want to depend on a fixture; this is a live-site
 * canary.
 *
 * Usage:
 *   STEER_WS=ws://127.0.0.1:8788 npx tsx tools/imdb-cold-start-smoke.mts
 *
 * Or pass a count: `RUN_COUNT=5 npx tsx ...`.
 */
import { chromium } from "playwright-core";

const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const COUNT = Number(process.env.RUN_COUNT ?? "5");

let pass = 0;
let fail = 0;
for (let i = 1; i <= COUNT; i++) {
  const label = `[run-${i}]`;
  let browser: import("playwright-core").Browser | undefined;
  try {
    browser = await chromium.connectOverCDP(WS);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("https://www.imdb.com/", { waitUntil: "load", timeout: 30000 });
    const title = await page.title();
    const heading = await page
      .locator("h3", { hasText: /Featured today/i })
      .first()
      .textContent({ timeout: 8000 })
      .catch(() => "");
    const bodyLen = await page.evaluate(
      () => (document.body?.textContent ?? "").length,
    );
    if (title.includes("IMDb") && (heading ?? "").includes("Featured today")) {
      console.log(
        `${label} OK title=${JSON.stringify(title)} heading=${JSON.stringify(heading)} bodyLen=${bodyLen}`,
      );
      pass++;
    } else {
      console.log(
        `${label} FAIL title=${JSON.stringify(title)} heading=${JSON.stringify(heading)} bodyLen=${bodyLen}`,
      );
      fail++;
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.log(`${label} FAIL ${msg.slice(0, 200)}`);
    fail++;
  } finally {
    try {
      await browser?.close();
    } catch {
      // ignore
    }
  }
}
console.log("");
console.log(`=== ${pass}/${COUNT} passed ===`);
process.exit(fail === 0 ? 0 : 1);
