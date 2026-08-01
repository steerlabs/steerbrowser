import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
  const body = m[1]!;
  if (/consent/.test(body) || /granted/.test(body) || /denied/.test(body) || /UpdateGCM/.test(body)) {
    if (body.length < 3000 && body.length > 20) {
      console.log(`len=${body.length}: ${body.slice(0, 500)}`);
      console.log("---");
    }
  }
}
process.exit(0);
