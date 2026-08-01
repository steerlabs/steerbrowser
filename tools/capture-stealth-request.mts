/**
 * Capture the EXACT HTTP/2 request stealth Chrome sends for /search
 * after DataDome's post-challenge redirect. We already know chromeFetch
 * with a valid stolen cookie still 403s, so something at the request
 * layer (header order, casing, missing header, extra header) differs
 * between stealth Chrome and our stack. CDP gives us the raw headers
 * in send order.
 */
import puppeteer from "puppeteer";
import fs from "node:fs";

const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox", "--disable-dev-shm-usage", "--disable-infobars",
    "--window-size=1920,1080",
    "--lang=en-US,en",
  ],
  ignoreDefaultArgs: ["--enable-automation"],
});
const page = await browser.newPage();
await page.evaluateOnNewDocument(`
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
  if (!window.chrome) window.chrome = { app:{}, runtime:{}, loadTimes:function(){}, csi:function(){} };
  Object.defineProperty(navigator, 'languages', { get: () => Object.freeze(['en-US', 'en']) });
  try { delete window.__puppeteer_evaluation_script__; } catch(e) {}
  try { for (var key of Object.keys(window)) { if (key.startsWith('$cdc_') || key.startsWith('cdc_')) try { delete window[key]; } catch(e){} } } catch(e) {}
`);
await page.setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36");

const client = await page.target().createCDPSession();
await client.send("Network.enable");
const captures: any[] = [];
client.on("Network.requestWillBeSent", (evt: any) => {
  if (evt.request.url.includes("/search?find_desc=pizza")) {
    captures.push({ stage: "sent", url: evt.request.url, headers: evt.request.headers, method: evt.request.method });
  }
});
client.on("Network.requestWillBeSentExtraInfo", (evt: any) => {
  if (evt.requestId && captures.some(c => !c.extraHeaders)) {
    const capture = captures[captures.length - 1];
    if (capture) capture.extraHeaders = evt.headers;
  }
});

await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
await new Promise(r => setTimeout(r, 3000));
await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "networkidle2", timeout: 60000 });
await new Promise(r => setTimeout(r, 4000));

await browser.close();
console.log(`Captured ${captures.length} /search requests:\n`);
for (const c of captures) {
  console.log(`URL: ${c.url}`);
  console.log(`Method: ${c.method}`);
  console.log("Headers (request object):");
  for (const [k, v] of Object.entries(c.headers)) console.log(`  ${k}: ${String(v).slice(0, 80)}`);
  if (c.extraHeaders) {
    console.log("ExtraInfo headers (actual wire order):");
    for (const [k, v] of Object.entries(c.extraHeaders)) console.log(`  ${k}: ${String(v).slice(0, 80)}`);
  }
  console.log("---");
}
fs.writeFileSync("/tmp/stealth-request-captures.json", JSON.stringify(captures, null, 2));
process.exit(0);
