/**
 * Multi-site cold-start smoke. Drives Playwright via `connectOverCDP`
 * against the native server through a list of "hard" sites whose
 * page.goto / page.evaluate paths surfaced regressions during the
 * EngineNavOptions / protocol-pending-nav fix work. Each site runs
 * a fixed number of fresh navigations on a shared connection (we do
 * NOT restart the server between iterations — this stresses the
 * silent-V8-rebuild + lifecycle reconcile paths).
 *
 * Usage:
 *   RUN_COUNT=2 npx tsx tools/multi-site-cold-smoke.mts
 */
import { chromium } from "playwright-core";

const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const COUNT = Number(process.env.RUN_COUNT ?? "2");

const SITES: Array<{
  label: string;
  url: string;
  expectTitleMatches: RegExp;
}> = [
  { label: "imdb", url: "https://www.imdb.com/", expectTitleMatches: /IMDb/i },
  { label: "ddg", url: "https://duckduckgo.com/?q=opensteer", expectTitleMatches: /opensteer|DuckDuckGo/i },
  { label: "stackoverflow", url: "https://stackoverflow.com/", expectTitleMatches: /Stack Overflow/i },
  { label: "wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser", expectTitleMatches: /Web browser|Wikipedia/i },
  { label: "twitch", url: "https://www.twitch.tv/", expectTitleMatches: /Twitch/i },
  { label: "bbc", url: "https://www.bbc.com/", expectTitleMatches: /BBC/i },
  { label: "airbnb", url: "https://www.airbnb.com/", expectTitleMatches: /Airbnb/i },
];

let totalPass = 0;
let totalFail = 0;
const failures: string[] = [];

for (const site of SITES) {
  let sitePass = 0;
  let siteFail = 0;
  for (let i = 1; i <= COUNT; i++) {
    const label = `[${site.label}/${i}]`;
    let browser: import("playwright-core").Browser | undefined;
    const t0 = Date.now();
    try {
      browser = await chromium.connectOverCDP(WS);
      const context = browser.contexts()[0] ?? (await browser.newContext());
      const page = await context.newPage();
      await page.goto(site.url, { waitUntil: "load", timeout: 30000 });
      const title = (await page.title()).slice(0, 80);
      const elapsed = Date.now() - t0;
      if (site.expectTitleMatches.test(title)) {
        console.log(`${label} OK title=${JSON.stringify(title)} ms=${elapsed}`);
        sitePass++;
      } else {
        console.log(`${label} FAIL_TITLE title=${JSON.stringify(title)} ms=${elapsed}`);
        siteFail++;
        failures.push(`${label} unexpected title ${JSON.stringify(title)}`);
      }
      await page.close().catch(() => {});
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const elapsed = Date.now() - t0;
      console.log(`${label} FAIL ${msg.slice(0, 160)} ms=${elapsed}`);
      siteFail++;
      failures.push(`${label} ${msg.slice(0, 200)}`);
    } finally {
      try {
        await browser?.close();
      } catch {
        // ignore
      }
    }
  }
  console.log(`  ${site.label} ${sitePass}/${COUNT}`);
  totalPass += sitePass;
  totalFail += siteFail;
}

console.log("");
console.log(`=== ${totalPass}/${totalPass + totalFail} passed ===`);
if (failures.length) {
  console.log("Failures:");
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(totalFail === 0 ? 0 : 1);
