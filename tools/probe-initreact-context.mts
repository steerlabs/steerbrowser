import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const url = "https://s3-media0.fl.yelpcdn.com/assets/public/module_yelp-frontend_shared-fa9d8bd055c793085b9487a8f8d0879a8cf6e590.yji-db0f5bc22168fbd3.mjs";
const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 30000 });
const src = await r.response.text();
const idx = src.indexOf("window.yelp.initReactComponents=");
if (idx < 0) {
  console.log("NOT found (in this revision)");
  process.exit(0);
}
const snippet = src.slice(Math.max(0, idx - 400), idx + 600);
console.log(snippet);
process.exit(0);
