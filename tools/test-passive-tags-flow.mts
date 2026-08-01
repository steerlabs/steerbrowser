/**
 * Test: load /sf via chromeFetch, then run the HTML through PageRuntime
 * so tags.js executes. Check if a datadome cookie ends up in the jar.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("=== Step 1: chromeFetch /sf (no JS) ===");
const r = await chromeFetch("https://www.yelp.com/sf", {
  profile, cookieJar: jar, timeout: 60_000,
});
const html = await r.response.text();
console.log(`  status=${r.response.status}  len=${html.length}`);
console.log(`  has ddjskey: ${html.includes("ddjskey")}`);
console.log(`  has tags.js: ${html.includes("js.datadome.co/tags.js")}`);
console.log(`  cookies before render: ${jar.getCookies().length}`);

console.log("\n=== Step 2: load /sf HTML into PageRuntime (run tags.js) ===");
const rt = new PageRuntime();
const t0 = Date.now();
const loadResult = await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});
// Wait for async tags.js to complete (it's marked async)
await new Promise(r => setTimeout(r, 4000));
const renderResult = await rt.render({ scriptTimeout: 5000, skipExtraction: true, captureNetwork: true });
await rt.close();
console.log(`  elapsed: ${Date.now() - t0}ms`);

console.log("\n=== Step 2b: network requests during render ===");
const allNetwork = [
  ...((loadResult as any).network?.entries ?? []),
  ...((renderResult as any).network?.entries ?? []),
];
for (const e of allNetwork) {
  if (/datadome|captcha-delivery|tags\.js/i.test(e.url ?? "")) {
    console.log(`  ${e.method ?? "GET"} ${e.url} → ${e.status ?? "?"}`);
  }
}
console.log(`  total network: ${allNetwork.length}`);

console.log("\n=== Step 3: cookies after render ===");
const cookies = jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("datadome"));
for (const c of cookies) {
  console.log(`  ${c.name}=${c.value.slice(0, 50)}  (${c.domain})`);
}
console.log(`  total: ${cookies.length}`);
console.log(`  has datadome: ${cookies.some(c => c.name === "datadome")}`);
process.exit(0);
