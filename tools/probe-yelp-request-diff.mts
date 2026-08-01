/**
 * Capture the actual /search request bytes from both chromium-bridge
 * AND chromeFetch, side by side, to find what differs.
 *
 * Plan:
 *   1. Use chromium-bridge with CDP Network domain to capture exact
 *      request headers + TLS used.
 *   2. Use STEER_LOG_OUTBOUND=1 to capture chromeFetch request.
 *   3. Diff.
 */
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";
import { chromeFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

process.env.STEER_LOG_OUTBOUND = "1";
try { (await import("node:fs")).unlinkSync("/tmp/our-outbound.jsonl"); } catch {}

const profile = selectProfile(0);
const jar = new CookieJar();

console.log("Step 1: chromium-bridge /sf to mint cookie");
await chromiumFetch("https://www.yelp.com/sf", { timeout: 60000, cookieJar: jar });
const dd = jar.getCookies().find((c: any) => c.name === "datadome");
console.log(`  datadome cookie minted: ${!!dd}`);

console.log("\nStep 2: chromeFetch /search with the real cookie");
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/sf",
});
const html = await r.response.text();
console.log(`  status=${r.response.status} bytes=${html.length}`);

console.log("\n--- chromeFetch outbound log entries ---");
const fs = await import("node:fs");
try {
  const lines = fs.readFileSync("/tmp/our-outbound.jsonl", "utf8").trim().split("\n");
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.url?.includes("yelp.com/search") || entry.url?.includes("/sf")) {
        console.log(`  ${entry.method} ${entry.url}`);
        if (entry.headers && Array.isArray(entry.headers)) {
          for (const [k, v] of entry.headers) {
            console.log(`    ${k}: ${typeof v === 'string' ? v.slice(0, 100) : v}`);
          }
        }
      }
    } catch {}
  }
} catch (e: any) { console.log("  (no log)", e.message); }
process.exit(0);
