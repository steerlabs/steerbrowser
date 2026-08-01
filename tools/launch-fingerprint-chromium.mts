/**
 * Launch the patched fingerprint-chromium binary via puppeteer and
 * navigate to Yelp. Minimal-flag set based on
 * ~/Developer/trendup/opensteer-labs/browser-patches/stealth-launch.mjs
 *
 * The key anti-detect insight (from the browser-patches README + audit)
 * is that `ignoreDefaultArgs: true` is required — puppeteer's defaults
 * leak automation signals (--enable-automation, --metrics-recording-only,
 * --use-mock-keychain, --password-store=basic, ...). We have to hand-pick
 * a minimal flag set to avoid them.
 *
 * On real Mac hardware in headed mode the fingerprint patches don't
 * require an explicit seed — the GPU + native rendering produce a
 * realistic fingerprint on their own. We only add --fingerprint=<seed>
 * and related flags in headless mode.
 *
 * Usage:
 *   npx tsx tools/launch-fingerprint-chromium.mts
 *   npx tsx tools/launch-fingerprint-chromium.mts https://www.amazon.com
 */
import os from "node:os";
import path from "node:path";

const CHROMIUM_BINARY = path.join(
  os.homedir(),
  "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium",
);

const DEFAULT_URL = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

async function main() {
  const url = process.argv[2] || DEFAULT_URL;
  const keepOpen = process.argv.includes("--keep-open");
  const headless = process.argv.includes("--headless");

  const puppeteer = (await import("puppeteer")).default;

  const userDataDir = `/tmp/fp-chromium-${Date.now()}`;
  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ];
  if (headless) {
    args.push(
      "--headless=new",
      "--force-color-profile=display-p3-d65",
      "--fingerprint=42",
      "--fingerprint-platform=macos",
      "--fingerprint-brand=chrome",
    );
  }
  args.push(url);

  console.log("launching:", CHROMIUM_BINARY);
  console.log("args:", args.join(" "));

  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_BINARY,
    headless: headless ? "new" as any : false,
    ignoreDefaultArgs: true,
    args,
    defaultViewport: null,
  });

  const pages = await browser.pages();
  const page = pages[0] || (await browser.newPage());

  const t0 = Date.now();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch (e) {
    console.warn("goto warning:", (e as Error).message);
  }
  const elapsedLoad = Date.now() - t0;

  // Give the page a few seconds for client-side rendering + any anti-bot
  // challenge to resolve; Yelp's SDK will run in the background.
  await new Promise((r) => setTimeout(r, 5_000));

  const finalUrl = page.url();
  const title = await page.title();
  const html = await page.content();
  const bodyText = await page.evaluate(() => document.body?.innerText.slice(0, 400) ?? "");
  const isCaptcha = html.includes("captcha-delivery.com") || title.toLowerCase().includes("captcha");
  const hasBiz = html.includes("/biz/");
  const hasYelpSerp = html.includes("PizzaPizzaPasta") || html.includes('data-testid="serp-ia-card"') || /\/biz\/[a-z0-9-]+/.test(html);

  const fp = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    webdriver: (navigator as any).webdriver,
    platform: navigator.platform,
    chromeRuntime: typeof (window as any).chrome?.runtime,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: (navigator as any).deviceMemory,
    dpr: devicePixelRatio,
    colorDepth: screen.colorDepth,
    screen: `${screen.width}x${screen.height}`,
    languages: navigator.languages,
    secChUaPlatform: (navigator as any).userAgentData?.platform,
    secChUaBrands: (navigator as any).userAgentData?.brands,
  }));

  console.log("\n=== Result ===");
  console.log("goto elapsed:", elapsedLoad, "ms");
  console.log("finalUrl:", finalUrl);
  console.log("title:", title);
  console.log("html length:", html.length);
  console.log("isCaptcha:", isCaptcha);
  console.log("hasBizLinks:", hasBiz);
  console.log("looksLikeSerp:", hasYelpSerp);
  console.log("bodyTextPrefix:", bodyText.slice(0, 200));
  console.log("\n=== Fingerprint signals ===");
  console.log(JSON.stringify(fp, null, 2));

  if (keepOpen) {
    console.log("\nkeep-open: holding browser. Ctrl+C to quit.");
    await new Promise(() => {});
  } else {
    await browser.close();
  }
}

await main();
process.exit(0);
