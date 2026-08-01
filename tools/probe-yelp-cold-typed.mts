/**
 * Simulate user typing yelp.com/search directly in URL bar:
 *   - No cookies
 *   - No referrer
 *   - sec-fetch-site=none (real Chrome value for typed nav)
 *   - sec-fetch-mode=navigate
 *   - sec-fetch-user=?1
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();

console.log("=== Test 1: cold typed (no warmup, no referrer) ===");
const jar1 = new CookieJar();
const r1 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar1, timeout: 60_000 }
);
const body1 = await r1.response.text();
console.log(`status=${r1.response.status} len=${body1.length} dd=${body1.includes("captcha-delivery")}`);
console.log("xdd-b:", r1.response.headers.get("x-dd-b"));
console.log("xdatadome:", r1.response.headers.get("x-datadome"));
const ir1 = body1.match(/'s':(\d+)/);
const rt1 = body1.match(/'rt':'([^']+)'/);
if (ir1) console.log(`IR=${ir1[1]} rt=${rt1?.[1]}`);

console.log("\n=== Test 2: cold homepage warmup → /search ===");
const jar2 = new CookieJar();
const home = await chromeFetch("https://www.yelp.com/", { profile, cookieJar: jar2, timeout: 60_000 });
console.log(`home status=${home.response.status} cookies=${jar2.getCookies().filter(c=>c.domain.includes("yelp")).map(c=>c.name).join(",")}`);
await new Promise(r => setTimeout(r, 1500));
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar2, timeout: 60_000, referrer: "https://www.yelp.com/" }
);
const body2 = await r2.response.text();
console.log(`status=${r2.response.status} len=${body2.length} dd=${body2.includes("captcha-delivery")}`);
const ir2 = body2.match(/'s':(\d+)/);
const rt2 = body2.match(/'rt':'([^']+)'/);
if (ir2) console.log(`IR=${ir2[1]} rt=${rt2?.[1]}`);

console.log("\n=== Test 3: render homepage with full JS (let DataDome JS run) → /search ===");
const { PageRuntime } = await import("../src/renderer/engine.js");
const { selectProfile } = await import("../src/fingerprint/profiles.js");
const jar3 = new CookieJar();
const runtime = new PageRuntime();
try {
  const homeR = await chromeFetch("https://www.yelp.com/", { profile, cookieJar: jar3, timeout: 60_000 });
  const homeBody = await homeR.response.text();
  console.log(`home status=${homeR.response.status} len=${homeBody.length}`);
  await runtime.load({
    html: homeBody,
    url: "https://www.yelp.com/",
    profile: selectProfile(42),
    cookieJar: jar3,
  });
  // Render with scripts to allow DataDome to upgrade the cookie
  await runtime.render({ scriptTimeout: 8000 });
  console.log(`after-render cookies: ${jar3.getCookies().filter(c=>c.domain.includes("yelp")).map(c=>c.name+"="+c.value.slice(0,12)).join(", ")}`);
  console.log(`datadome cookie: ${jar3.getCookies().find(c=>c.name==="datadome")?.value.slice(0,40) ?? "(none)"}`);
  // Now attempt /search with the upgraded jar
  await runtime.close();
  await new Promise(r => setTimeout(r, 1500));
  const r3 = await chromeFetch(
    "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
    { profile, cookieJar: jar3, timeout: 60_000, referrer: "https://www.yelp.com/" }
  );
  const body3 = await r3.response.text();
  console.log(`/search status=${r3.response.status} len=${body3.length} dd=${body3.includes("captcha-delivery")}`);
  const ir3 = body3.match(/'s':(\d+)/);
  if (ir3) console.log(`IR=${ir3[1]}`);
} finally {
  await runtime.close().catch(()=>{});
}
process.exit(0);
