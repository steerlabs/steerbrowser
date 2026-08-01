/**
 * Debug why tags.js POST to api-js.datadome.co doesn't fire in our
 * renderer. Instrument the XHR/fetch layer directly and log every
 * network attempt the VM makes.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();
console.log(`/sf len=${html.length}  cookies before=${jar.getCookies().length}`);

const rt = new PageRuntime();
await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});

// Wait longer for async tags.js + its subsequent POST to complete
console.log("waiting 8s for async scripts...");
await new Promise(r => setTimeout(r, 8000));

// Try poking the VM to see what's loaded
const probe = await rt.render({
  scriptTimeout: 5000, skipExtraction: true,
  evaluation: { expression: `
    const scripts = Array.from(document.scripts).map(s => ({ src: s.src, async: s.async, hasText: !!s.textContent }));
    const ddRelated = scripts.filter(s => /datadome/i.test(s.src));
    return JSON.stringify({
      totalScripts: scripts.length,
      ddScripts: ddRelated,
      hasDdjskey: typeof window.ddjskey === 'string',
      ddjskey: window.ddjskey,
      hasDdOptions: typeof window.ddoptions === 'object',
      cookieViaDocument: document.cookie.slice(0, 400),
    });
  `},
});
await rt.close();

const r2 = JSON.parse(String((probe as any).evaluationResult));
console.log("\nVM state:");
console.log(`  total scripts: ${r2.totalScripts}`);
console.log(`  DD-related scripts:`, r2.ddScripts);
console.log(`  window.ddjskey: ${r2.ddjskey}`);
console.log(`  document.cookie: ${r2.cookieViaDocument}`);

console.log("\nXHR log (all requests):");
const log = getXhrDebugLog();
for (const e of log) {
  const hit = /datadome|tags\.js|api-js/i.test(e.url);
  if (hit) console.log(`  ${(e as any).method ?? "?"} ${e.url.slice(0, 120)}  → ${e.status}`);
}
console.log(`  DD-matching entries in xhr log: ${log.filter(e => /datadome|tags\.js|api-js/i.test(e.url)).length} / ${log.length}`);

console.log("\nJar cookies after render:");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("datadome"))) {
  console.log(`  ${c.name}=${c.value.slice(0, 40)}  (${c.domain})`);
}
process.exit(0);
