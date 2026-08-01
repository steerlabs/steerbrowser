/**
 * Fire both our stack AND puppeteer Chrome at tls.peet.ws in quick
 * succession. If every reported field matches, TLS is pixel-identical
 * and the rt:'c' vs rt:'i' gap is NOT TLS. If anything differs, that
 * gap is the tell.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import puppeteer from "puppeteer";

console.log("=== OUR STACK ===");
{
  const r = await chromeFetch("https://tls.peet.ws/api/clean", {
    profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 20_000,
  });
  console.log(await r.response.text());
}

console.log("\n=== PUPPETEER CHROME HEADLESS ===");
{
  const browser = await puppeteer.launch({
    headless: "new", args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });
  const page = await browser.newPage();
  await page.goto("https://tls.peet.ws/api/clean", { waitUntil: "domcontentloaded" });
  const body = await page.evaluate(() => document.body.innerText);
  console.log(body);
  await browser.close();
}
process.exit(0);
