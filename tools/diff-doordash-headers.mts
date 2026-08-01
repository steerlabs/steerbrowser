/**
 * Diff the FIRST request sent to www.doordash.com between:
 *   - real puppeteer-Chrome (via CDP Network.requestWillBeSentExtraInfo)
 *   - our chromeFetch
 *
 * The wire layer (TLS+H2) is byte-perfect Chrome 147 per memory; if CF
 * flags us pre-JS, the divergence is in headers (presence, value, or
 * order). Print both so we can read off the exact difference.
 */
import puppeteer from "puppeteer";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const URL_ = "https://www.doordash.com/";

console.log("=== 1. Real Chrome — CDP requestWillBeSentExtraInfo ===\n");
const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
});
try {
  const page = await browser.newPage();
  const client = await page.target().createCDPSession();
  await client.send("Network.enable");

  let chromeFirstHeaders: Record<string, string> | null = null;
  let chromeUrl = "";
  client.on("Network.requestWillBeSentExtraInfo", (e) => {
    if (chromeFirstHeaders) return;
    chromeFirstHeaders = e.headers;
  });
  client.on("Network.requestWillBeSent", (e) => {
    if (e.documentURL === URL_ && !chromeUrl) {
      chromeUrl = e.request.url;
    }
  });

  const resp = await page.goto(URL_, { waitUntil: "domcontentloaded", timeout: 30_000 });
  console.log(`real-chrome status: ${resp?.status()}`);

  if (chromeFirstHeaders) {
    console.log(`\nReal Chrome headers (in CDP order):`);
    for (const [k, v] of Object.entries(chromeFirstHeaders)) {
      console.log(`  ${k}: ${String(v).slice(0, 120)}`);
    }
  } else {
    console.log("  (no requestWillBeSentExtraInfo captured)");
  }
} finally {
  await browser.close();
}

console.log("\n\n=== 2. Our chromeFetch — instrumented headers ===\n");

// Patch dispatchFetch via env / debug flag if available; otherwise just
// print what fetch.ts produces and we'll augment manually.
process.env["STEER_DEBUG_REQUEST_HEADERS"] = "1";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch(URL_, { profile, cookieJar: jar, timeout: 30_000 });
console.log(`our-stack status: ${r.response.status}`);

// fetch.ts returns requestHeaders in the result
console.log(`\nOur request headers (in emit order):`);
for (const [k, v] of Object.entries(r.requestHeaders ?? {})) {
  console.log(`  ${k}: ${String(v).slice(0, 120)}`);
}

process.exit(0);
