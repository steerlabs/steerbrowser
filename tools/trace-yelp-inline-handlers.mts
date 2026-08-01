/**
 * Dump Yelp HTML lines referencing initReactComponents, criticalCSSReady,
 * recordDone — reveal exactly what code calls them and in what order.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
// Find any reference
const keywords = ["initReactComponents", "criticalCSSReady", "recordDone", "hypernova", "send_page_view", "page_view", "ga4Tag", "hydrateRoot"];
const lines = html.split("\n");
for (let i = 0; i < lines.length; i++) {
  const line = lines[i]!;
  for (const kw of keywords) {
    if (line.includes(kw)) {
      console.log(`[${kw}] L${i}: ${line.slice(0, 500)}`);
      break;
    }
  }
}
process.exit(0);
