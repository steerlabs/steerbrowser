import fs from "node:fs";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

let h = fs.readFileSync("/tmp/yelp-interstitial.html", "utf8");
const shim = `<script>window.__Z = 'shim-ran'; console.error('ZZZ shim ran at', Date.now());</script>`;
h = h.replace("<head>", "<head>" + shim);

console.log(`h size: ${h.length}`);
console.log(`shim present: ${h.includes("__Z = 'shim-ran'")}`);

const rt = new PageRuntime();
await rt.load({
  html: h, url: "https://geo.captcha-delivery.com/interstitial/",
  profile: getDefaultProfile(), cookieJar: new CookieJar(),
  timeout: 30_000, captureNetwork: false,
});
await rt.render({ scriptTimeout: 6000, skipExtraction: true });
const r = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: {
    expression: `return JSON.stringify({ Z: window.__Z || null, ddm: typeof window.ddm, scriptCount: document.querySelectorAll('script').length });`,
  },
});
await rt.close();
console.log((r as any).evaluationResult);
process.exit(0);
