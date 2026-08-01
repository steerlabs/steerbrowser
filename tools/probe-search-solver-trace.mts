/**
 * Trace the DataDome solver path for /search. Does it detect challenge?
 * Does it fetch interstitial? Does it post back? Does the retry succeed?
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { isDataDomeChallenge, solveDataDomeChallenge, extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

// Warm /sf
console.log("Step 1: /sf warm");
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });
await runtime.render({ scriptTimeout: 60_000, skipExtraction: true,
  evaluation: { expression: "await new Promise(r => setTimeout(r, 8000)); return 'done';", timeout: 12_000 } });
await runtime.close();

console.log(`  cookies: ${jar.getCookies().map(c => c.name).sort().join(", ")}`);

console.log("\nStep 2: /search direct call (no challenge auto-solver)");
const { engineFetch } = await import("../src/browser/fetch.js");
const r2 = await engineFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA", {
  profile, cookieJar: jar, referrer: "https://www.yelp.com/sf",
  destination: "document", timeout: 60_000, redirect: "manual",
});
const html2 = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${html2.length}`);
console.log(`  isDataDomeChallenge: ${isDataDomeChallenge(html2)}`);
const config = extractDataDomeConfig(html2);
console.log(`  config: ${JSON.stringify(config).slice(0, 300)}`);

console.log("\nStep 3: try solver");
const ddBefore = jar.getCookies().find(c => c.name === "datadome")?.value.slice(0, 50);
const solved = await solveDataDomeChallenge(html2, "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA", profile, jar);
console.log(`  solver returned: ${solved ? "non-null jar" : "null"}`);
const ddAfter = jar.getCookies().find(c => c.name === "datadome")?.value.slice(0, 50);
console.log(`  datadome before: ${ddBefore}`);
console.log(`  datadome after:  ${ddAfter}`);
console.log(`  cookie changed: ${ddBefore !== ddAfter}`);

console.log("\nStep 4: retry /search");
const r3 = await engineFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA", {
  profile, cookieJar: jar, referrer: "https://www.yelp.com/sf",
  destination: "document", timeout: 60_000, redirect: "manual",
});
const html3 = await r3.response.text();
console.log(`  status=${r3.response.status} bytes=${html3.length}`);
const config3 = extractDataDomeConfig(html3);
console.log(`  rt code: ${config3?.rt ?? "(no challenge)"}`);
console.log(`  hash: ${config3?.hsh ?? "(none)"}`);
process.exit(0);
