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

// Patch module 516's s(A, Q) to log + sendBeacon
const patch = `function s(A,Q){try{(window.__ddInternalS=window.__ddInternalS||[]).push([A, typeof Q==='string'?Q.slice(0,400):typeof Q==='object'?JSON.stringify(Q).slice(0,400):typeof Q]); navigator.sendBeacon('/trace', JSON.stringify(window.__ddInternalS));}catch(e){}`;
const before = h.length;
h = h.replace(/function s\(A,Q\)\{/, patch);
console.log("patch delta:", h.length - before);

const PORT = 7453;
let serverLog: any[] = [];
const server = http.createServer((req, res) => {
  if (req.url === "/trace" && req.method === "POST") {
    let body = "";
    req.on("data", c => body += c);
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

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-chrome-intS"] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await new Promise(r => setTimeout(r, 10_000));
} finally { await browser.close(); server.close(); }

console.log(`\nChrome internal s() calls: ${serverLog.length}`);
for (const [k, v] of serverLog) console.log(`  ${k}: ${v}`);
fs.writeFileSync("/tmp/chrome-internal-s.json", JSON.stringify(serverLog, null, 2));
process.exit(0);
