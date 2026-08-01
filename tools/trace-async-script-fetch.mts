/**
 * Verify extractScripts correctly identifies tags.js as async-external,
 * then watch whether PageRuntime actually fetches it.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractScripts } from '../src/renderer/scripts.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();

const scripts = extractScripts(html, "https://www.yelp.com/sf");
const ddScripts = scripts.filter(s => s.src && /datadome/i.test(s.src));
console.log(`total scripts: ${scripts.length}`);
console.log(`DD scripts in descriptors:`);
for (const s of ddScripts) {
  console.log(`  src=${s.src}  async=${s.async}  defer=${s.defer}  type=${s.type}  order=${s.order}`);
}

// Trace what happens when this descriptor is handed to fetch. Monkey-patch
// engineFetch-like output by installing a global logger.
const origFetch = (globalThis as any).fetch;
let count = 0;
(globalThis as any).__steerTraceFetch = (url: string) => {
  count++;
  if (/datadome|tags\.js|api-js/i.test(url)) console.log(`  fetch[${count}]: ${url}`);
};

const rt = new PageRuntime();
const t0 = Date.now();
const loadResult = await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});
console.log(`\nload returned in ${Date.now() - t0}ms`);
const log = (loadResult as any).networkLog;
console.log(`networkLog shape: ${log ? Object.keys(log).join(",") : "null"}`);
const entries = log?.entries ?? [];
console.log(`networkLog entries during load: ${entries.length}`);
const ddReq = entries.filter((e: any) => /datadome|tags\.js|api-js/i.test(e.url ?? ""));
console.log(`\nDD-related network during load: ${ddReq.length}`);
for (const e of ddReq) console.log(`  ${e.method ?? "GET"} ${e.url}  → ${e.status}`);

await rt.close();
process.exit(0);
