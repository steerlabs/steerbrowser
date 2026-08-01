/**
 * End-to-end with ZERO hacks — just chromeFetch + PageRuntime doing
 * what Chrome does: load the page, let the scripts run, harvest the
 * cookie they set, and continue.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("[1] chromeFetch /sf (raw HTML)");
const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await sf.response.text();
console.log(`  status=${sf.response.status}  len=${html.length}  cookies=${jar.getCookies().length}`);

console.log("[2] render /sf in PageRuntime (natural async-script path)");
const rt = new PageRuntime();
const t0 = Date.now();
await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});
// The load-complete dispatch happens inside PageRuntime.load; but tags.js
// fires its POST AFTER load. We need to actually wait for that to finish.
// Fire a no-op render so the VM keeps processing async microtasks.
await rt.render({ scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return '1';` },
});
await new Promise(r => setTimeout(r, 8000));
await rt.close();
console.log(`  render elapsed: ${Date.now() - t0}ms`);
const dd = jar.getCookies().find(c => c.name === "datadome");
console.log(`  datadome: ${dd?.value.slice(0, 50) ?? "MISSING"}`);
console.log(`  total cookies: ${jar.getCookies().length}`);

console.log("\n[3] chromeFetch /search");
const t1 = Date.now();
const search = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const resultHtml = await search.response.text();
const biz = (resultHtml.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  status=${search.response.status}  len=${resultHtml.length}  elapsed=${Date.now() - t1}ms`);
console.log(`  hasCaptcha=${resultHtml.includes("captcha-delivery")}`);
console.log(`  biz=${biz}`);
console.log(`  hasPizza=${resultHtml.toLowerCase().includes("pizza") && resultHtml.length > 100_000}`);
process.exit(0);
