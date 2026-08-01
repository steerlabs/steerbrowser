import os from "node:os";
import path from "node:path";

const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
const puppeteer = (await importRuntime("puppeteer")).default;
const binary = path.join(os.homedir(), "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium");

const browser = await puppeteer.launch({
  executablePath: binary,
  headless: false,
  ignoreDefaultArgs: true,
  args: [
    `--user-data-dir=/tmp/real-sf-${Date.now()}`,
    "--no-first-run", "--no-default-browser-check", "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});
try {
  const page = await browser.newPage();
  const gaEvents: any[] = [];
  const cdp = await page.target().createCDPSession();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e: any) => {
    if (e.request.url.includes("google-analytics.com") || e.request.url.includes("/g/collect") || e.request.url.includes("snowplow") || e.request.url.includes("/com.snowplowanalytics.snowplow/")) {
      gaEvents.push({ url: e.request.url.slice(0, 200), method: e.request.method });
    }
  });

  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 30000 });
  await new Promise((r) => setTimeout(r, 5000));
  console.log("After DOMContentLoaded + 5s:");
  const c1 = await page.cookies();
  console.log(`  cookies: ${c1.filter((c:any)=>c.name.startsWith("_ga") || c.name.startsWith("spid") || c.name.startsWith("spses")).map((c:any)=>c.name).join(", ") || "(none analytics)"}`);

  await new Promise((r) => setTimeout(r, 5000));
  const c2 = await page.cookies();
  console.log(`After total 10s:`);
  console.log(`  analytics cookies: ${c2.filter((c:any)=>c.name.startsWith("_ga") || c.name.startsWith("spid") || c.name.startsWith("spses")).map((c:any)=>c.name).join(", ") || "(none)"}`);

  console.log(`\nGA/Snowplow network requests during /sf: ${gaEvents.length}`);
  for (const e of gaEvents.slice(0, 10)) console.log(`  ${e.method} ${e.url}`);
} finally {
  await browser.close();
}
process.exit(0);
