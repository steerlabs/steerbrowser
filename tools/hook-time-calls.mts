/**
 * Hook performance.now() and Date.now() calls inside the DataDome captcha
 * runtime to find which clock pKtw1D actually reads from. Patch the runtime
 * with a wrapper that logs every call and the caller stack.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

// Inject a tiny prelude that wraps performance.now() and Date.now() to log
// counts and last few values per "session" inside __steerTimeCalls.
const prelude = `<script>
(function(){
  window.__steerTimeCalls = { perfNow: 0, dateNow: 0, perfTimeOrigin: 0, dateNew: 0, samples: [] };
  var realPerfNow = performance.now.bind(performance);
  var realDateNow = Date.now.bind(Date);
  performance.now = function() {
    var v = realPerfNow();
    window.__steerTimeCalls.perfNow++;
    if (window.__steerTimeCalls.samples.length < 10) {
      window.__steerTimeCalls.samples.push({ kind: "perfNow", v: v });
    }
    return v;
  };
  Date.now = function() {
    var v = realDateNow();
    window.__steerTimeCalls.dateNow++;
    if (window.__steerTimeCalls.samples.length < 10) {
      window.__steerTimeCalls.samples.push({ kind: "dateNow", v: v });
    }
    return v;
  };
})();
</script>`;
h = h.replace("<head>", "<head>" + prelude);

// Also patch s() so we can see what value pKtw1D gets
const sPatch = `function s(A,Q){try{(window.__ddInternalS=window.__ddInternalS||[]).push([A, typeof Q==='string'?Q.slice(0,400):typeof Q==='object'?JSON.stringify(Q).slice(0,400):typeof Q]); if (A==='pKtw1D') window.__steerTimeCalls.pKtw1DRecorded = { value: Q, perfNowAtThatPoint: realPerfNow(), dateNowAtThatPoint: realDateNow() };}catch(e){}`;
h = h.replace(/function s\(A,Q\)\{/, sPatch);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 5 });
await new Promise(r => setTimeout(r, 3500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    timeCalls: window.__steerTimeCalls,
    pKtw1DEntry: (window.__ddInternalS || []).find(e => e[0] === 'pKtw1D'),
  });` },
});
await rt.close();
console.log(JSON.stringify(JSON.parse(String((probe as any).evaluationResult)), null, 2));
process.exit(0);
