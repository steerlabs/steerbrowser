/**
 * Capture what headers our stack sends to yelp.com/search (the classifier
 * request). Compare order and values against real Chrome's.
 */
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch } from "../src/browser/fetch.js";

const profile = selectProfile(1);
const jar = new CookieJar();

// Hit httpbin first to see headers, then yelp to trigger real flow
const r = await engineFetch("https://httpbin.org/headers", {
  profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 15_000,
});
const body = await r.response.text();
console.log("=== Our stack headers (from httpbin) ===");
console.log(body);
process.exit(0);
