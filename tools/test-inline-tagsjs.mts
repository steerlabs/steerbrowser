/**
 * Inline tags.js into /sf HTML before loading into PageRuntime, so
 * it runs synchronously at parse time instead of via the async
 * external-fetch path (which silently no-ops for us).
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("[1] chromeFetch /sf");
const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await sf.response.text();

console.log("[2] fetch tags.js");
const tags = await chromeFetch("https://js.datadome.co/tags.js", { profile, cookieJar: jar, timeout: 30_000 });
const tagsJs = await tags.response.text();
console.log(`  tags.js: ${tagsJs.length} bytes`);

console.log("[3] inline tags.js into /sf HTML");
// Replace: <script ... src="https://js.datadome.co/tags.js" async="true"></script>
// Must also patch ddoptions.endpoint because inline scripts have no
// document.currentScript.src, which tags.js uses to derive the endpoint
// (falling back to empty string and silently dropping the POST).
const scriptTag = /<script[^>]*src="https:\/\/js\.datadome\.co\/tags\.js"[^>]*><\/script>/;
const match = html.match(scriptTag);
console.log(`  match: ${match?.[0]?.slice(0, 120)}`);
html = html.replace(scriptTag,
  `<script>if(window.ddoptions)window.ddoptions.endpoint="https://api-js.datadome.co/js/";</script>` +
  `<script>${tagsJs}</script>`,
);
console.log(`  modified HTML len: ${html.length}`);

console.log("[4] load modified HTML into PageRuntime");
const rt = new PageRuntime();
const t0 = Date.now();
await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});

// Fire load event inside the VM, then wait outside for the POST to run
console.log("  firing load event...");
await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    try { window.dispatchEvent(new Event('DOMContentLoaded')); } catch(e) {}
    try { window.dispatchEvent(new Event('load')); } catch(e) {}
    return JSON.stringify({ fired: true, readyState: document.readyState });
  `},
});
console.log("  waiting 10s for POST to fire + response...");
await new Promise(r => setTimeout(r, 10000));

const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    return JSON.stringify({
      docCookie: document.cookie.slice(0, 800),
      hasDDtag: typeof window.DataDomeJsTag !== 'undefined',
      hasDDopts: typeof window.dataDomeOptions,
      hasDDoptions: typeof window.ddoptions,
      ddopts: window.dataDomeOptions ? Object.keys(window.dataDomeOptions).slice(0, 20) : null,
      endpoint: window.dataDomeOptions?.endpoint,
      readyState: document.readyState,
      hasXHR: typeof window.XMLHttpRequest,
      hasFetch: typeof window.fetch,
      ddShouldSkip: window.ddShouldSkipFingerPrintReq,
    });
  `},
});
await rt.close();
const st = JSON.parse(String((probe as any).evaluationResult));

console.log(`\n[5] elapsed ${Date.now() - t0}ms`);
console.log(`  DataDomeJsTag: ${st.hasDDtag}`);
console.log(`  readyState: ${st.readyState}`);
console.log(`  window.dataDomeOptions: ${st.hasDDopts}  endpoint=${st.endpoint}`);
console.log(`  window.ddoptions: ${st.hasDDoptions}`);
console.log(`  dataDomeOptions keys: ${JSON.stringify(st.ddopts)}`);
console.log(`  ddShouldSkipFingerPrintReq: ${st.ddShouldSkip}`);
console.log(`  XHR type: ${st.hasXHR}  fetch type: ${st.hasFetch}`);
console.log(`  document.cookie: ${st.docCookie?.slice(0, 200)}`);

console.log("\n[6] XHR log (DD-related):");
const log = getXhrDebugLog().filter(e => /datadome|tags\.js|api-js/i.test(e.url));
for (const e of log) {
  console.log(`  ${(e as any).method ?? "?"} ${e.url.slice(0, 130)}  → ${e.status}`);
  const b: string = (e as any).requestBody ?? "";
  if (b) console.log(`    body(${b.length}): ${b.slice(0, 200)}`);
}

console.log("\n[7] Jar cookies:");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("datadome"))) {
  console.log(`  ${c.name}=${c.value.slice(0, 40)}  (${c.domain})`);
}
process.exit(0);
