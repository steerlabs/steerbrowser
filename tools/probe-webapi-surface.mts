import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><body></body></html>`,
  url: "https://www.yelp.com/sf",
  profile, cookieJar: jar,
  timeout: 10_000,
  responseHeaders: { "content-type": "text/html" },
});

const result = await runtime.render({
  scriptTimeout: 5_000,
  evaluation: {
    expression: `
      var apis = [
        "MutationObserver", "IntersectionObserver", "ResizeObserver", "PerformanceObserver",
        "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
        "queueMicrotask", "structuredClone",
        "MessageChannel", "MessagePort", "BroadcastChannel",
        "AbortController", "AbortSignal", "Worker", "SharedWorker",
        "customElements", "HTMLElement", "ShadowRoot",
        "Event", "CustomEvent", "EventTarget",
        "history", "navigator", "performance", "fetch", "XMLHttpRequest",
        "localStorage", "sessionStorage", "indexedDB",
        "ReactDOM", "React"
      ];
      var out = {};
      for (var i = 0; i < apis.length; i++) {
        var k = apis[i];
        try { out[k] = typeof window[k]; } catch(_){ out[k] = "err"; }
      }
      return JSON.stringify(out);
    `,
    timeout: 5_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
