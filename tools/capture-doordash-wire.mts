/**
 * Drive real puppeteer-Chromium AT DoorDash through mitmproxy:8443.
 * Capture lands in /tmp/mitm-doordash-real.jsonl. Then disconnect
 * proxy and run our chromeFetch through 127.0.0.1:8443 explicitly so
 * its wire bytes also land in the same proxy → /tmp/mitm-doordash-ours.jsonl.
 */
import os from "node:os";
import path from "node:path";
import { unlinkSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

console.log("Step 1: real Chromium (puppeteer) → DoorDash via mitmproxy:8443");
const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--no-sandbox",
    "--proxy-server=127.0.0.1:8443",
    "--ignore-certificate-errors",
    "--allow-insecure-localhost",
    "--disable-blink-features=AutomationControlled",
  ],
});
try {
  const page = await browser.newPage();
  const resp = await page.goto("https://www.doordash.com/", { waitUntil: "domcontentloaded", timeout: 45_000 });
  console.log(`  real-chrome status: ${resp?.status()}`);
  await new Promise((r) => setTimeout(r, 3000));
} finally {
  await browser.close();
}

console.log("\nStep 2: our chromeFetch → DoorDash via mitmproxy:8443");
// chromeFetch supports an HTTP proxy via options.proxy
const profile = getDefaultProfile();
const jar = new CookieJar();
try {
  const r = await chromeFetch("https://www.doordash.com/", {
    profile,
    cookieJar: jar,
    timeout: 30_000,
    proxy: { url: "http://127.0.0.1:8443" } as any,
  });
  const body = await r.response.text();
  console.log(`  our-stack status: ${r.response.status}  bytes: ${body.length}`);
} catch (err: any) {
  console.log(`  our-stack ERR: ${err?.message ?? err}`);
}

// Move the second capture to a separate file (mitmdump appends to one file).
// We can't separate via the addon, so dump whatever's in /tmp/mitm-doordash-real.jsonl
console.log("\nDone. Capture file: /tmp/mitm-doordash-real.jsonl");
process.exit(0);
