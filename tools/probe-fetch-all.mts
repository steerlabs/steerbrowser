/**
 * Simpler trace — patch at later stage after DOM ready, so the patched
 * fetch gets used by subsequent code. Also patch XMLHttpRequest.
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
      // Observe-only: look at network tracker's subresources list
      await new Promise(function(r){ setTimeout(r, 12000); });
      var tracker = window.__steerNetworkTracker || null;
      // Grab what we can from window
      return JSON.stringify({
        cookieEnd: (document.cookie || "").split(";").map(function(s){return s.trim().split("=")[0];}).filter(Boolean).sort(),
        trackerPresent: !!tracker,
      });
    `,
    timeout: 20_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();

console.log("\nFinal cookies:", jar.getCookies().map(c => c.name).sort().join(", "));

// Check network tracker for bunsen call
const networkEntries = (result as any).networkTrace || null;
console.log("networkTrace:", networkEntries ? "present" : "missing");
process.exit(0);
