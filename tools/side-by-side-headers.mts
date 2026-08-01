/**
 * Both our stack and puppeteer hit an endpoint that echoes full HTTP/2
 * request headers in the order received. Compare for differences.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import puppeteer from "puppeteer";

// tls.peet.ws has /api/all which echoes headers in original order
const target = "https://tls.peet.ws/api/all";

console.log("=== OUR STACK ===");
{
  const r = await chromeFetch(target, {
    profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 20_000,
  });
  const json = JSON.parse(await r.response.text());
  console.log("http_version:", json.http_version);
  console.log("http2.akamai_fingerprint:", json.http2?.akamai_fingerprint);
  console.log("http2.akamai_fingerprint_hash:", json.http2?.akamai_fingerprint_hash);
  console.log("http2.sent_frames:", JSON.stringify(json.http2?.sent_frames, null, 2));
  console.log("sent headers (in order):");
  for (const h of json.http2?.sent_frames?.find((f: any) => f.frame_type === "HEADERS")?.headers ?? []) {
    console.log(`  ${h}`);
  }
}

console.log("\n=== PUPPETEER CHROME HEADLESS ===");
{
  const browser = await puppeteer.launch({
    headless: "new", args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });
  const page = await browser.newPage();
  await page.goto(target, { waitUntil: "domcontentloaded" });
  const body = await page.evaluate(() => document.body.innerText);
  const json = JSON.parse(body);
  console.log("http_version:", json.http_version);
  console.log("http2.akamai_fingerprint:", json.http2?.akamai_fingerprint);
  console.log("http2.akamai_fingerprint_hash:", json.http2?.akamai_fingerprint_hash);
  console.log("http2.sent_frames:", JSON.stringify(json.http2?.sent_frames, null, 2));
  console.log("sent headers (in order):");
  for (const h of json.http2?.sent_frames?.find((f: any) => f.frame_type === "HEADERS")?.headers ?? []) {
    console.log(`  ${h}`);
  }
  await browser.close();
}
process.exit(0);
