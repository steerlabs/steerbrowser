/**
 * Call /bunsen/api/bunsen/events/v1 directly with a sensible payload and
 * inspect Set-Cookie. If this returns spid/spses, our issue is purely that
 * the page rendering doesn't fire the actual payload. If it doesn't return
 * them, spid/spses come from somewhere else entirely.
 */
import { chromeFetch, engineFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

// Warm session
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
console.log("Cookies after /sf:", jar.getCookies().map(c => c.name).sort().join(", "));

// Minimal bunsen payload
const payload = JSON.stringify({
  events: [{
    event_id: "test-" + Date.now(),
    event_name: "page_view",
    timestamp: Date.now(),
    event_body: { page_url: "https://www.yelp.com/sf" }
  }]
});

try {
  const result = await engineFetch("https://www.yelp.com/bunsen/api/bunsen/events/v1", {
    profile,
    cookieJar: jar,
    pageUrl: "https://www.yelp.com/sf",
    method: "POST",
    body: payload,
    headers: { "Content-Type": "application/json" },
    destination: "empty",
    mode: "cors",
    credentials: "include",
  });
  console.log("Bunsen response status:", result.response.status);
  const headers: Record<string, string> = {};
  result.response.headers.forEach((v, k) => (headers[k] = v));
  console.log("Headers:", Object.keys(headers).join(", "));
  console.log("Set-Cookie:", headers["set-cookie"] || "(none)");
  const body = await result.response.text();
  console.log("Body (first 500):", body.slice(0, 500));
} catch (e) {
  console.log("Error:", (e as Error).message);
}

console.log("\nCookies after bunsen:", jar.getCookies().map(c => c.name).sort().join(", "));
process.exit(0);
