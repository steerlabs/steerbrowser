/**
 * Hook navigator.userAgent and webgl.getParameter inside the captcha worker
 * to dump the {ua, hc, pf, mob, lgs, onL, glvd, glrd} object that's hashed
 * for factor=0. Compare ours vs Chrome.
 */
import http from "node:http";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

// Inject a hook that captures the worker env object.
const prelude = `<script>
(function() {
  // Replace the factor=0 worker function. We patch the Blob construction
  // so the worker code sees the env object before it gets hashed.
  // Actually simpler: patch crypto.subtle.digest to log the input.
  if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest) {
    var orig = window.crypto.subtle.digest.bind(window.crypto.subtle);
    window.crypto.subtle.digest = function(alg, data) {
      try {
        var bytes = new Uint8Array(data);
        // Look for JSON-like content at the start
        var s = "";
        for (var i = 0; i < Math.min(bytes.length, 800); i++) {
          var c = bytes[i];
          if (c >= 32 && c < 127) s += String.fromCharCode(c);
          else s += "?";
        }
        if (s.includes('"ua"') || s.includes('"glvd"')) {
          (window.__hashInputs = window.__hashInputs || []).push({ kind: "envJson", len: bytes.length, preview: s.slice(0, 600) });
        } else if (bytes.length < 80) {
          // Probably a small hash result being re-hashed
          (window.__hashInputs = window.__hashInputs || []).push({ kind: "small", len: bytes.length, hex: Array.from(bytes).map(function(b){return b.toString(16).padStart(2, "0")}).join("").slice(0, 64) });
        } else {
          (window.__hashInputs = window.__hashInputs || []).push({ kind: "big", len: bytes.length });
        }
      } catch(e) {}
      return orig(alg, data);
    };
  }
})();
</script>`;
h = h.replace(/<head>/i, "<head>" + prelude);

console.log("=== ours ===");
const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 1 });
await new Promise(r => setTimeout(r, 3000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__hashInputs || [])` },
});
await rt.close();
const oursInputs = JSON.parse(String((probe as any).evaluationResult));
for (const entry of oursInputs) {
  if (entry.kind === "envJson") console.log("OURS env JSON:", entry.preview);
}
console.log("OURS hashInputs count:", oursInputs.length);

// Now real Chrome
console.log("\n=== chrome ===");
const PORT = 7779;
const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(h);
});
await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));
try {
  const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-worker-env"] });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await new Promise(r => setTimeout(r, 8_000));
    const inputs = await page.evaluate(() => (window as any).__hashInputs || []);
    for (const entry of inputs) {
      if (entry.kind === "envJson") console.log("CHR  env JSON:", entry.preview);
    }
    console.log("CHR  hashInputs count:", inputs.length);
  } finally { await browser.close(); }
} finally { server.close(); }
process.exit(0);
