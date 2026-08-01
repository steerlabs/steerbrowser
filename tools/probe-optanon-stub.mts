/**
 * Check if the OneTrust SDK stub script (otSDKStub.js) actually loads and
 * runs in our renderer. Inject an observer BEFORE the inline script that
 * creates it, and log the network activity.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 90_000,
  evaluation: {
    expression: `
      await new Promise(function(resolve){ setTimeout(resolve, 15000); });
      var scripts = Array.from(document.querySelectorAll("script[src]"));
      var otSdkInDom = scripts.some(function(s){ return /cookielaw\\.org/.test(s.src); });
      var otSdkInDomDetailed = scripts.filter(function(s){ return /cookielaw|onetrust|optanon/i.test(s.src); }).map(function(s){ return { src: s.src, parentTag: s.parentNode && s.parentNode.tagName, type: s.type || "", async: s.async, defer: s.defer }; });
      return JSON.stringify({
        otSdkScripts: otSdkInDomDetailed,
        hasOneTrust: typeof window.OneTrust,
        hasOnetrust: typeof window.Onetrust,
        hasOptanonActiveGroups: typeof window.OnetrustActiveGroups,
        activeGroups: String(window.OnetrustActiveGroups || ""),
        hasOptanon: typeof window.Optanon,
        hasGtag: typeof window.gtag,
        hasGa4Tag: typeof window.ga4Tag,
        ga4DataLayerLen: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
        ga4Events: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try { return JSON.stringify(e).slice(0,100); } catch(_){ return "?"; }}) : null,
        dataLayerLen: Array.isArray(window.dataLayer) ? window.dataLayer.length : null,
        dataLayerEvents: Array.isArray(window.dataLayer) ? window.dataLayer.map(function(e){ try { return JSON.stringify(e).slice(0,100); } catch(_){ return "?"; }}) : null,
        fetchesInFlight: window.__steerPendingNetworkRequests || 0
      });
    `,
    timeout: 60_000,
  },
});

console.log("OneTrust/gtag state after 15s wait:");
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
