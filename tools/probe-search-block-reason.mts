/**
 * Capture EVERYTHING about the /search 403 — request headers we sent,
 * response headers/body we got, datadome cookie payload before/after.
 * Anti-bot blocks usually encode the reason code in the response — that
 * narrows "why we look like a bot" from "any of 50 things" to something
 * specific.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

console.log("Step 1: warm /sf with full PageRuntime render");
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });
await runtime.render({ scriptTimeout: 60_000, skipExtraction: true,
  evaluation: { expression: "await new Promise(r => setTimeout(r, 8000)); return 'done';", timeout: 12_000 } });
await runtime.close();
const ddBefore = jar.getCookies().find(c => c.name === "datadome");
console.log(`  datadome cookie len=${ddBefore?.value.length} preview=${ddBefore?.value.slice(0, 60)}`);
console.log(`  cookies: ${jar.getCookies().map(c => c.name).sort().join(", ")}`);

console.log("\nStep 2: small delay then GET /search");
await new Promise(r => setTimeout(r, 1500));
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const html2 = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${html2.length}`);

console.log("\n--- Request headers we sent ---");
const reqHeaders = (r2 as any).requestHeaders ?? {};
for (const [k, v] of Object.entries(reqHeaders)) {
  console.log(`  ${k}: ${String(v).slice(0, 150)}`);
}

console.log("\n--- Response headers ---");
r2.response.headers.forEach((v, k) => {
  if (k === "set-cookie" || k.startsWith("x-") || k === "server" || k === "date" || k.startsWith("content-")) {
    console.log(`  ${k}: ${String(v).slice(0, 200)}`);
  }
});

const ddAfter = jar.getCookies().find(c => c.name === "datadome");
console.log(`\ndatadome cookie AFTER /search: len=${ddAfter?.value.length}`);
console.log(`  ${ddAfter?.value.slice(0, 100)}`);
console.log(`  changed: ${ddAfter?.value !== ddBefore?.value}`);

console.log("\n--- /search response body (first 1500) ---");
console.log(html2.slice(0, 1500));
process.exit(0);
