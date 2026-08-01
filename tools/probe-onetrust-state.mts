/**
 * Observe OneTrust loaded state, consent groups, and the yelp analytics
 * gate state over time. Hypothesis: OneTrust loads cookies but its JS
 * `OneTrust.GetDomainData()` / getConsent APIs don't report analytics as
 * consented, so every consent-gated useEffect in React stays inactive.
 */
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
      var ot = window.OneTrust;
      var active = null;
      try { active = ot && ot.IsAlertBoxClosed && ot.IsAlertBoxClosed(); } catch(e){}
      var domainData = null;
      try { domainData = ot && ot.GetDomainData ? ot.GetDomainData() : null; } catch(e){}
      return JSON.stringify({
        OneTrust: typeof ot,
        OneTrustKeys: ot ? Object.keys(ot).slice(0, 40) : null,
        OptanonConsent: typeof window.OptanonConsent,
        OptanonWrapper: typeof window.OptanonWrapper,
        alertClosed: active,
        domainDataKeys: domainData ? Object.keys(domainData).slice(0, 20) : null,
        domainDataGroups: domainData && domainData.Groups ? domainData.Groups.length : null,
        cookieOptanon: (document.cookie.match(/OptanonConsent[^;]+/) || [])[0] ? "present" : "absent",
        yuc: (document.cookie.match(/yuc=[^;]+/) || [])[0] || null,
        dataLayer: typeof window.dataLayer,
        dataLayerLen: Array.isArray(window.dataLayer) ? window.dataLayer.length : null,
        onConsentGroups: window.OptanonActiveGroups || null
      });
    `,
    timeout: 15_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
