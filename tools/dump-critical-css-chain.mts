/**
 * Print full code of the critical CSS + initReactComponents chain scripts.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
const lines = html.split("\n");
// Print lines 53, 71, 213, 214, 215, 216, 217
const targetLines = [53, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 213, 214, 215, 216, 217, 218, 219, 220];
for (const i of targetLines) {
  if (lines[i]) {
    console.log(`=== L${i} (${lines[i]!.length} chars) ===`);
    console.log(lines[i]!.slice(0, 1500));
    console.log();
  }
}
process.exit(0);
