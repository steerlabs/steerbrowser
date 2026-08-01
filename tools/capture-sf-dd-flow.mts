/**
 * Via CDP, intercept every request/response during stealth Chrome's
 * /sf load so we can see EXACTLY which network exchange sets the
 * datadome cookie on the passive path.
 */
import { getDefaultProfile } from '../src/fingerprint/profiles.js';

const puppeteer = await import("puppeteer");
const browser = await puppeteer.default.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--window-size=1920,1080",
    "--lang=en-US,en",
  ],
  ignoreDefaultArgs: ["--enable-automation"],
});
const page = await browser.newPage();
await page.evaluateOnNewDocument(`
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
  if (!window.chrome) {
    window.chrome = { app: {}, runtime: {}, loadTimes: function(){}, csi: function(){} };
  }
`);

const profile = getDefaultProfile();
await page.setUserAgent(profile.userAgent);

const client = await page.createCDPSession();
await client.send("Network.enable");
const reqs = new Map<string, { url: string; method: string; headers: any; postData: string | undefined; t: number }>();
client.on("Network.requestWillBeSent", (ev: any) => {
  reqs.set(ev.requestId, {
    url: ev.request.url, method: ev.request.method,
    headers: ev.request.headers, postData: ev.request.postData,
    t: ev.timestamp,
  });
  if (/datadome|captcha-delivery/i.test(ev.request.url)) {
    console.log(`\n→ ${ev.request.method} ${ev.request.url.slice(0, 180)}`);
    if (ev.request.postData) console.log(`  POST body (first 300): ${ev.request.postData.slice(0, 300)}`);
  }
});
client.on("Network.responseReceived", (ev: any) => {
  if (/datadome|captcha-delivery/i.test(ev.response.url)) {
    const setCookie = ev.response.headers["set-cookie"] || ev.response.headers["Set-Cookie"];
    console.log(`← ${ev.response.status} ${ev.response.url.slice(0, 180)}`);
    if (setCookie) console.log(`  Set-Cookie: ${String(setCookie).slice(0, 300)}`);
    console.log(`  Content-Type: ${ev.response.headers["content-type"] || ev.response.headers["Content-Type"]}`);
  }
});

console.log("→ goto https://www.yelp.com/sf");
try { await page.goto("https://www.yelp.com/sf", { waitUntil: "networkidle2", timeout: 45000 }); }
catch (e: any) { console.log("nav:", e.message); }

await new Promise(r => setTimeout(r, 3000));
const cookies = await page.cookies();
const dd = cookies.find((c: any) => c.name === "datadome");
console.log(`\nFinal datadome cookie: ${dd ? dd.value.slice(0, 60) : "MISSING"}`);
console.log(`Total cookies: ${cookies.length}`);

await browser.close();
process.exit(0);
