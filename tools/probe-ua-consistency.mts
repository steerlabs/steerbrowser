/**
 * plv2 hashes navigator.{ua, hc, pf} + userAgentData from a Worker,
 * sends to server. Server cross-checks with HTTP User-Agent header.
 * Any mismatch between main-window nav, worker nav, HTTP UA, and
 * sec-ch-ua headers is an instant tell.
 */
import { selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch } from "../src/browser/fetch.js";

const profile = selectProfile(1);

console.log("=== Profile UA ===");
console.log("profile.userAgent:", profile.userAgent);
console.log("profile.platform:", profile.platform);

// Probe main window + worker navigator
const jar = new CookieJar();
const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile,
  cookieJar: jar,
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return new Promise((resolve) => {
        const main = {
          ua: navigator.userAgent,
          platform: navigator.platform,
          uad: navigator.userAgentData ? {
            mobile: navigator.userAgentData.mobile,
            platform: navigator.userAgentData.platform,
            brands: navigator.userAgentData.brands,
          } : null,
        };
        const workerSrc = 'self.postMessage({ ua: navigator.userAgent, platform: navigator.platform, uad: navigator.userAgentData ? { mobile: navigator.userAgentData.mobile, platform: navigator.userAgentData.platform, brands: navigator.userAgentData.brands } : null });';
        const blob = new Blob([workerSrc], { type: "application/javascript" });
        const u = URL.createObjectURL(blob);
        const w = new Worker(u);
        w.onmessage = (ev) => { URL.revokeObjectURL(u); w.terminate(); resolve({ main: main, worker: ev.data }); };
        w.onerror = () => { URL.revokeObjectURL(u); w.terminate(); resolve({ main: main, worker: null }); };
        setTimeout(() => { try { w.terminate(); } catch {} resolve({ main: main, worker: "timeout" }); }, 5000);
      });
    `,
    timeout: 12_000,
  },
});
console.log("\n=== Main window vs Worker ===");
console.log(JSON.stringify((r as any).evaluationResult, null, 2));

// Probe HTTP-level UA that actually goes out
console.log("\n=== HTTP level UA (from a real fetch) ===");
const httpJar = new CookieJar();
try {
  const fetchResult = await engineFetch("https://httpbin.org/headers", {
    profile, cookieJar: httpJar, destination: "document", redirect: "manual", userActivation: false, timeout: 15_000,
  });
  const body = await fetchResult.response.text();
  console.log(body);
} catch (e: any) {
  console.log("http probe failed:", e.message);
}

process.exit(0);
