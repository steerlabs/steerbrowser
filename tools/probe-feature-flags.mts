/**
 * Check what Yelp's feature-flag system reports for snowplow + other
 * analytics gates. Discover whether missing cookies are due to upstream
 * feature flags being disabled (which is Yelp's decision, not our bug)
 * vs. a JS execution bug in our env.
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
      await new Promise(function(r){ setTimeout(r, 8000); });
      // Feature flags: window.yelp.server_experiments or window.yelp.experiments
      var yelp = window.yelp || {};
      var expsRaw = yelp.server_experiments || yelp.experiments || yelp.y_fex || null;
      var keys = expsRaw ? Object.keys(expsRaw).filter(function(k){ return /snowplow|analytics|pageview/i.test(k); }) : null;
      var flags = {};
      if (keys) { for (var i = 0; i < keys.length; i++) { try { flags[keys[i]] = expsRaw[keys[i]]; } catch(_){} } }
      var sampleKeys = expsRaw ? Object.keys(expsRaw).slice(0, 30) : null;
      // Dump yelp.react_root_props.analytics
      var rrp = yelp.react_root_props || null;
      var analytics = rrp ? (rrp.analyticsProps || rrp.analyticsConfig || rrp.analytics || null) : null;
      return JSON.stringify({
        yelpKeys: Object.keys(yelp).slice(0, 40),
        cookieTypePreferencesHeader: yelp.cookieTypePreferencesHeader || null,
        expsKeys: sampleKeys,
        snowplowAnalyticsFlags: flags,
        analyticsPropsKeys: analytics ? Object.keys(analytics).slice(0, 20) : null,
        analyticsPropsRaw: analytics ? JSON.stringify(analytics).slice(0, 1000) : null,
        gaConfigPresent: !!(rrp && (rrp.gaConfig || rrp.ga4Config)),
        snowplowConfigPresent: !!(rrp && (rrp.snowplowConfig || rrp.snowplow)),
      });
    `,
    timeout: 20_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
