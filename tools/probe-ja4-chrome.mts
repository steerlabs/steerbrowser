/**
 * Real Chrome (puppeteer) hitting tls.peet.ws — compare TLS fingerprint
 * against our stack's output directly.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: "new",
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto("https://tls.peet.ws/api/clean", { waitUntil: "domcontentloaded" });
  const body = await page.evaluate(() => document.body.innerText);
  console.log(body);
} finally {
  await browser.close();
}
process.exit(0);
