/**
 * Find how module_yelp-frontend_shared-fa9d8bd0* is referenced — is it a
 * top-level <script>, a <link modulepreload>, or only loaded via dynamic
 * import from another module?
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
const target = "fa9d8bd0";
const re = new RegExp(`[^"']*${target}[^"']*`, "g");
let m;
while ((m = re.exec(html)) !== null) {
  const start = Math.max(0, m.index - 100);
  const end = Math.min(html.length, m.index + 200);
  console.log(`Found at ${m.index}: ${html.slice(start, end).replace(/\n/g, "\\n")}`);
  console.log("---");
}
process.exit(0);
