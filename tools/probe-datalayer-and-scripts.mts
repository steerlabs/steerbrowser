import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 60_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 10000); });
      return JSON.stringify({
        dataLayer: window.dataLayer ? window.dataLayer.map(function(e){ try{return JSON.stringify(e);}catch(_){return "?";}}) : null,
        ga4DataLayer: window.ga4DataLayer ? window.ga4DataLayer.map(function(e){ try{return JSON.stringify(e);}catch(_){return "?";}}) : null,
        google_tag_manager: typeof window.google_tag_manager,
        ga: typeof window.ga,
        gtag: typeof window.gtag,
        ga4Tag: typeof window.ga4Tag,
        sp: typeof window.sp,
        snowplow: typeof window.snowplow,
        snowplow_collector_api: typeof window.sp_collector,
        snowplowRanOnce: typeof window.sp_main,
        spTracker: typeof window._sp_,
        // trackers stored under window.__sp_tracker_*?
        spKeys: Object.keys(window).filter(function(k){ return /^_sp|^sp[_.]|snowplow/i.test(k); }),
        gaKeys: Object.keys(window).filter(function(k){ return /^ga|_ga|gtag|_gcl|google_tag/i.test(k); })
      });
    `,
    timeout: 15_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
