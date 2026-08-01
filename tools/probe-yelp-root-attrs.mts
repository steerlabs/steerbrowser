import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();
const attrs = ["data-component-id", "data-hypernova", "data-loadable-ssr-chunks", "data-chunk", "data-testid", "data-reactroot", "data-react", "gondola-ssr"];
for (const a of attrs) {
  const count = (html.match(new RegExp(a, "g")) || []).length;
  console.log(a, count);
}
// Look for gondola/hypernova patterns
const gondolaIdx = html.indexOf("gondola");
if (gondolaIdx > 0) console.log("\ngondola context:", html.slice(gondolaIdx, gondolaIdx + 300));
process.exit(0);
