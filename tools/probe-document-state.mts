/**
 * Check document visibility state, focus, prerender status — things gtag.js
 * uses to decide whether to fire analytics.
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
  scriptTimeout: 30_000,
  evaluation: {
    expression: `
      return JSON.stringify({
        visibilityState: document.visibilityState,
        hidden: document.hidden,
        hasFocus: typeof document.hasFocus === "function" ? document.hasFocus() : "(no hasFocus)",
        prerendering: "prerendering" in document ? document.prerendering : "(n/a)",
        webdriver: navigator.webdriver,
        platform: navigator.platform,
        language: navigator.language,
        userAgent: navigator.userAgent,
        cookieEnabled: navigator.cookieEnabled,
        doNotTrack: navigator.doNotTrack,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory,
        maxTouchPoints: navigator.maxTouchPoints,
        windowIsTop: window === window.top,
        windowIsSelf: window === window.self,
        readyState: document.readyState,
        bodyChildren: document.body ? document.body.children.length : -1,
        location: String(location.href),
        origin: location.origin
      });
    `,
    timeout: 10_000,
  },
});

console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
