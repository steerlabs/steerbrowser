/**
 * Route chromeFetch (the real serving-path function, not a custom impit
 * setup) through mitmproxy on 127.0.0.1:8443. We set STEER_MITM_PROXY
 * before importing tls-fetch so the module-level impit singleton is
 * built with `proxyUrl` + `ignoreTlsErrors`. PageRuntime-fired subresource
 * fetches also go through the proxy, so mitm captures the entire real
 * chromeFetch + renderer flow — exactly what runs in production.
 *
 * Precondition: mitmdump is running with
 *   --listen-port 8443 --set capture_file=/tmp/chromefetch-flows.jsonl
 */
import { unlinkSync } from "node:fs";

try {
  unlinkSync("/tmp/chromefetch-flows.jsonl");
} catch {}

// Must be set BEFORE importing any module that constructs impit.
process.env.STEER_MITM_PROXY = "http://127.0.0.1:8443";

const { chromeFetch } = await import("../src/browser/fetch.js");
const { PageRuntime } = await import("../src/renderer/engine.js");
const { getProfileById } = await import("../src/fingerprint/profiles.js");
const { CookieJar } = await import("../src/browser/cookies.js");

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

function rh(response: Response): Record<string, string> {
  const r: Record<string, string> = {};
  response.headers.forEach((v, k) => (r[k] = v));
  return r;
}

console.log("Step 1: chromeFetch /sf (via mitm)");
const t0 = Date.now();
const r1 = await chromeFetch("https://www.yelp.com/sf", {
  profile,
  cookieJar: jar,
  timeout: 30000,
});
const html1 = await r1.response.text();
console.log(`  status=${r1.response.status} bytes=${html1.length} elapsed=${Date.now() - t0}ms`);

console.log("Step 2: PageRuntime warmup (proxy-routed via STEER_MITM_PROXY)");
const runtime = new PageRuntime();
await runtime.load({
  html: html1,
  url: r1.finalUrl,
  profile,
  cookieJar: jar,
  timeout: 30000,
  responseHeaders: rh(r1.response),
});
await runtime.render({ scriptTimeout: 5000 });
await runtime.close();

const dd = jar.getCookies().find((c) => c.name === "datadome");
console.log(`  datadome: ${dd ? dd.value.slice(0, 60) + "..." : "MISSING"}`);
console.log(`  total cookies: ${jar.getCookies().length}`);

console.log("\nStep 3: chromeFetch /search (via mitm) — diff target");
const t1 = Date.now();
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  {
    profile,
    cookieJar: jar,
    timeout: 30000,
    // Match real Chrome's behavior: entering a URL in the address bar is
    // a fresh navigation (no Referer, sec-fetch-site=none). page.goto()
    // in puppeteer is the same.
  },
);
const html2 = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${html2.length} elapsed=${Date.now() - t1}ms`);
const biz = new Set((html2.match(/\/biz\/[a-z0-9-]+/g) || [])).size;
console.log(`  /biz/ links: ${biz}`);

console.log("\nDone. Flows written to /tmp/chromefetch-flows.jsonl");
process.exit(0);
