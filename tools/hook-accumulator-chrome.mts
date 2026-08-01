/**
 * Same accumulator hook as ours, but injected into a Chrome interstitial
 * served via localhost proxy.
 */
import http from "node:http";
import fs from "node:fs";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const interstitialUrl = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

// Inject the same D-hook and ALSO send results to our server via sendBeacon
const patch = `D = (function(_orig){ window.__ddDlog = []; return function(k, v) { try { window.__ddDlog.push([k, typeof v === 'string' ? v.slice(0, 200) : typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : String(v)]); navigator.sendBeacon('/trace', JSON.stringify(window.__ddDlog)); } catch(e){} return _orig.apply(this, arguments); }; })(I[0])`;
h = h.replace(/D\s*=\s*I\[0\]/, patch);

const PORT = 7452;
let serverLog: any[] = [];
const server = http.createServer((req, res) => {
  if (req.url === "/trace" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      try {
        const arr = JSON.parse(body);
        if (Array.isArray(arr) && arr.length > serverLog.length) serverLog = arr;
      } catch {}
      res.writeHead(204); res.end();
    });
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(h);
});
server.listen(PORT, "127.0.0.1");

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-acc"] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await new Promise(r => setTimeout(r, 12_000));
} finally { await browser.close(); server.close(); }

console.log("Chrome D() calls:", serverLog.length);
for (const [k, v] of serverLog) console.log(`  ${k}: ${v}`);
fs.writeFileSync("/tmp/chrome-accumulator.json", JSON.stringify(serverLog, null, 2));
process.exit(0);
