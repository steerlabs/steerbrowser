/**
 * Hypothesis: /search needs pre-established session trust. Test whether
 * sustained activity (multiple pages, organic delays) elevates us out of
 * the rt:'i' bucket. Try several browse paths before /search.
 */
import { chromeFetch, engineFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

async function visit(path: string, referer: string | null, label: string) {
  const url = `https://www.yelp.com${path}`;
  const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 60_000,
    ...(referer ? { referrer: referer } : {}) });
  const html = await r.response.text();
  console.log(`  [${label}] ${path} → status=${r.response.status} bytes=${html.length}`);
  if (r.response.status === 200 && html.length > 50000) {
    const runtime = new PageRuntime();
    const respHeaders: Record<string, string> = {};
    r.response.headers.forEach((v, k) => (respHeaders[k] = v));
    await runtime.load({ html, url: r.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });
    await runtime.render({ scriptTimeout: 60_000, skipExtraction: true,
      evaluation: { expression: "await new Promise(r => setTimeout(r, 5000)); return 'done';", timeout: 8_000 } });
    await runtime.close();
  }
  return { status: r.response.status, html };
}

console.log("=== Phase 1: warm with /sf ===");
await visit("/sf", null, "1");

console.log("\n=== Phase 2: organic delay ~10s, then explore /sf again ===");
await new Promise(r => setTimeout(r, 10_000));
await visit("/sf", "https://www.yelp.com/sf", "2");

console.log("\n=== Phase 3: try a non-search browse: /nearme/restaurants ===");
await new Promise(r => setTimeout(r, 8_000));
await visit("/nearme/restaurants", "https://www.yelp.com/sf", "3");

console.log("\n=== Phase 4: another organic delay then /search ===");
await new Promise(r => setTimeout(r, 12_000));
const result = await visit("/search?find_desc=pizza&find_loc=San+Francisco%2C+CA", "https://www.yelp.com/sf", "4-search");

const config = extractDataDomeConfig(result.html);
if (config) {
  console.log(`  /search rt code: ${config.rt}, hash: ${config.hsh}`);
} else if (result.status === 200) {
  console.log(`  /search SUCCESS! Title: ${(result.html.match(/<title>([^<]+)<\/title>/) || [])[1] || "?"}`);
}
console.log(`  cookies: ${jar.getCookies().map(c => c.name).sort().join(", ")}`);
process.exit(0);
