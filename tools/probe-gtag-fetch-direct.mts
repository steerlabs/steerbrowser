/**
 * Can we even FETCH the gtag.js resource on its own? If so, does its
 * body look like normal gtag code? This pins down "block at fetch" vs
 * "block at execute" vs "async race".
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

// Step 1: mint yelp cookies
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
await r1.response.text();
console.log("yelp /sf:", r1.response.status, "datadome=", jar.getCookies().find((c) => c.name === "datadome")?.value.slice(0, 30));

// Step 2: fetch gtag.js as a CDN script (cross-origin) with CORS headers
const gtagUrl = "https://www.googletagmanager.com/gtag/js?id=G-K9Z2ZEVC8C&l=ga4DataLayer";
const r2 = await chromeFetch(gtagUrl, {
  profile,
  cookieJar: jar,
  timeout: 30_000,
  referrer: "https://www.yelp.com/",
});
const body = await r2.response.text();
console.log("\ngtag.js:", r2.response.status, "bytes=", body.length);
console.log("  starts-with:", body.slice(0, 200).replace(/\s+/g, " "));
console.log("  has-ga4:", body.includes("__ga4_"), "has-gtag-lib:", body.includes("gtag"), "has-cookie:", body.includes("document.cookie"));
process.exit(0);
