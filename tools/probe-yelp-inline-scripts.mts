import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });
const html = await r.response.text();

// Find inline scripts mentioning gtag, ga4DataLayer, or snowplow
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] || "");
const relevant = scripts.filter((s) =>
  s.includes("gtag") || s.includes("ga4DataLayer") || s.includes("snowplow") || s.includes("_ga") || s.includes("OneTrust") || s.includes("OptanonConsent"),
);
console.log(`Total inline scripts: ${scripts.length}, analytics-related: ${relevant.length}`);
for (const s of relevant.slice(0, 10)) {
  const preview = s.trim().slice(0, 500);
  console.log("---");
  console.log(preview);
}
process.exit(0);
