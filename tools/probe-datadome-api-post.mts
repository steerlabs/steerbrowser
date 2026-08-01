/**
 * Capture the real Chrome POST to api-js.datadome.co/js/ via CDP.
 * Need: ordered request headers, request body shape, response shape.
 */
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
    `--user-data-dir=/tmp/dd-probe-${Date.now()}`,
    "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});

try {
  const page = await browser.newPage();
  const captured: any[] = [];
  const cdp = await page.target().createCDPSession();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e: any) => {
    if (e.request.url.includes("api-js.datadome.co") || e.request.url.includes("js.datadome.co")) {
      captured.push({
        type: "request",
        url: e.request.url,
        method: e.request.method,
        headers: e.request.headers,
        postData: e.request.postData?.slice(0, 500),
      });
    }
  });
  cdp.on("Network.responseReceived", (e: any) => {
    if (e.response.url.includes("datadome.co")) {
      captured.push({
        type: "response",
        url: e.response.url,
        status: e.response.status,
        headers: e.response.headers,
        protocol: e.response.protocol,
      });
    }
  });

  console.log("Loading /sf to trigger tags.js → api-js POST...");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 8000));

  console.log("\n--- DATADOME CAPTURED ---");
  for (const c of captured) {
    console.log(`\n[${c.type}] ${c.method ?? c.status} ${c.url}`);
    if (c.protocol) console.log(`  protocol: ${c.protocol}`);
    const keys = Object.keys(c.headers || {});
    for (const k of keys) {
      const v = String(c.headers[k] || "");
      console.log(`  ${k}: ${v.length > 250 ? v.slice(0, 250) + "..." : v}`);
    }
    if (c.postData) console.log(`  body (first 500): ${c.postData}`);
  }

  const cookies = await page.cookies();
  const dd = cookies.find((c: any) => c.name === "datadome");
  console.log(`\ndatadome cookie: ${dd ? dd.value.slice(0, 50) + "..." : "MISSING"}`);
} finally {
  await browser.close();
}
process.exit(0);
