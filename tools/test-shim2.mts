import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import fs from "node:fs";

// Replace the whole interstitial's VM with a trivial test script
let h = fs.readFileSync("/tmp/yelp-interstitial.html", "utf8");
h = h.replace(/<script>[\s\S]*?<\/script>/, `<script>window.__A='x'; console.log('vm-ran');</script>`);

const rt = new PageRuntime();
await rt.load({
  html: h, url: "https://geo.captcha-delivery.com/interstitial/",
  profile: getDefaultProfile(), cookieJar: new CookieJar(),
  timeout: 30_000, captureNetwork: false,
});
await rt.render({ scriptTimeout: 3000, skipExtraction: true });
const r = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({ A: window.__A, docReady: document.readyState });` },
});
await rt.close();
console.log((r as any).evaluationResult);
process.exit(0);
