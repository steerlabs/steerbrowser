/**
 * Search Yelp /sf HTML for analytics snippets and report what's there.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();

const patterns: Array<[string, RegExp]> = [
  ["gtag", /gtag\(/gi],
  ["dataLayer.push", /dataLayer\s*(?:\.push|\[)/gi],
  ["googletagmanager", /googletagmanager\.com/gi],
  ["google-analytics", /google-analytics\.com/gi],
  ["GTM-", /GTM-[A-Z0-9]{4,}/gi],
  ["G-", /G-[A-Z0-9]{10}/g],
  ["UA-", /UA-\d+-\d+/g],
  ["snowplow", /snowplow/gi],
  ["sp\\.js", /\bsp\.js/gi],
  ["5f33", /5f33/gi],
  ["collector.yelp", /collector\.yelp/gi],
  ["datadome tags", /datadome.*tags\.js/gi],
  ["js\\.datadome", /js\.datadome\.co/gi],
];
for (const [label, re] of patterns) {
  const matches = html.match(re);
  console.log(`${label}: ${matches ? matches.length : 0} occurrences${matches && matches.length < 10 ? " → " + matches.slice(0, 5).join(", ") : ""}`);
}
// Print a snippet around first gtag if found
const gtagIdx = html.indexOf("gtag(");
if (gtagIdx >= 0) {
  console.log(`\n--- gtag context (±100 chars at ${gtagIdx}):`);
  console.log(html.slice(Math.max(0, gtagIdx - 100), gtagIdx + 400));
}
const collectorIdx = html.indexOf("collector.yelp");
if (collectorIdx >= 0) {
  console.log(`\n--- collector.yelp context (±100 chars at ${collectorIdx}):`);
  console.log(html.slice(Math.max(0, collectorIdx - 100), collectorIdx + 400));
}
const snowplowIdx = html.toLowerCase().indexOf("snowplow");
if (snowplowIdx >= 0) {
  console.log(`\n--- snowplow context (±100 chars at ${snowplowIdx}):`);
  console.log(html.slice(Math.max(0, snowplowIdx - 100), snowplowIdx + 400));
}
process.exit(0);
