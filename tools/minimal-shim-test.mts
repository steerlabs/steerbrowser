import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { PageRuntime } from "../src/renderer/engine.js";

const rt = new PageRuntime();
await rt.load({
  html: `<!doctype html><html><head><script>window.__A='head-script-ran';</script></head><body><script>window.__B='body-script-ran';</script></body></html>`,
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  captureNetwork: false,
});
await rt.render({ scriptTimeout: 2000, skipExtraction: true });
const r = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({ A: window.__A, B: window.__B });` },
});
await rt.close();
console.log((r as any).evaluationResult);
process.exit(0);
