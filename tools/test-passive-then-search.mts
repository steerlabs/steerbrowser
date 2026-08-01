/**
 * End-to-end: warm up /sf with passive tags.js injection (mints a
 * trusted datadome cookie), then hit /search — without any fallback.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("[1] chromeFetch /sf (raw HTML)");
const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await sf.response.text();
console.log(`  status=${sf.response.status}  len=${html.length}  cookies=${jar.getCookies().length}`);

console.log("[2] fetch tags.js + inline with endpoint patch");
const tags = await chromeFetch("https://js.datadome.co/tags.js", { profile, cookieJar: jar, timeout: 30_000 });
const tagsJs = await tags.response.text();
const scriptTag = /<script[^>]*src="https:\/\/js\.datadome\.co\/tags\.js"[^>]*><\/script>/;
html = html.replace(scriptTag,
  `<script>if(window.ddoptions)window.ddoptions.endpoint="https://api-js.datadome.co/js/";</script>` +
  `<script>${tagsJs}</script>`,
);

console.log("[3] render /sf in PageRuntime → mints passive datadome cookie");
const rt = new PageRuntime();
const t0 = Date.now();
await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});
await rt.render({ scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    try { window.dispatchEvent(new Event('DOMContentLoaded')); } catch(e) {}
    try { window.dispatchEvent(new Event('load')); } catch(e) {}
    return '1';
  ` },
});
await new Promise(r => setTimeout(r, 8000));
await rt.close();
console.log(`  render elapsed: ${Date.now() - t0}ms`);
const dd = jar.getCookies().find(c => c.name === "datadome");
console.log(`  datadome cookie: ${dd?.value.slice(0, 50) ?? "MISSING"}`);

console.log("\n[4] chromeFetch /search with warmed jar");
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
if (biz > 0) {
  const names = [...resultHtml.matchAll(/href="(\/biz\/[^"?#]+)"[^>]*>([^<]+)</g)];
  const unique = new Set<string>();
  for (const [, url, name] of names.slice(0, 30)) {
    const n = name.trim();
    if (n.length > 2 && !n.match(/^\d+$/) && !unique.has(url)) {
      unique.add(url);
      console.log(`    - ${n}  ${url}`);
    }
    if (unique.size >= 10) break;
  }
}
process.exit(0);
