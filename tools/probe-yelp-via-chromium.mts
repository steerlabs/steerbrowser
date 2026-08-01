/**
 * End-to-end exercise of the chromium-bridge transport:
 *   1. Call chromiumFetch against Yelp
 *   2. Print rendered state + fingerprint signals + block status
 *   3. Then hit Amazon through the same singleton browser to confirm
 *      the reuse/idle path is healthy
 *
 * This is the smoke test for the real-browser integration path that
 * replaces happy-dom for sites our impit stack can't defeat.
 */
import { chromiumFetch, closeChromiumBridge } from "../src/oracle/chromium-bridge.js";
import { CookieJar } from "../src/browser/cookies.js";

async function probe(label: string, url: string) {
  const jar = new CookieJar();
  const r = await chromiumFetch(url, {
    cookieJar: jar,
    waitUntil: "domcontentloaded",
    settleMs: 3_500,
  });
  const bizCount = (r.html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
  const cookies = jar.getCookies();
  console.log(`\n=== ${label} ===`);
  console.log("finalUrl:", r.finalUrl);
  console.log("title:", r.title);
  console.log("status:", r.response.status);
  console.log("html length:", r.html.length);
  console.log("blocked:", r.blocked);
  console.log("/biz/ link count:", bizCount);
  console.log("fetchMs:", r.fetchMs);
  console.log("cookies captured:", cookies.length);
  const dd = cookies.find((c) => c.name === "datadome");
  if (dd) {
    console.log("datadome cookie:", dd.value.slice(0, 30), "...");
  }
  const bodyPrefix = r.html.replace(/\s+/g, " ").slice(0, 200);
  console.log("body prefix:", bodyPrefix);
  return r;
}

try {
  await probe("Yelp (DataDome)", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco");
  await probe("Amazon", "https://www.amazon.com/s?k=laptop");
  await probe("example.com", "https://example.com/");
} finally {
  await closeChromiumBridge();
}
process.exit(0);
