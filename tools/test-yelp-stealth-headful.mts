/**
 * Use our stealth-patched puppeteer launch (same patches as
 * src/browser/challenge-solver.ts::solveWithBrowser) in HEADFUL mode.
 * Previous vanilla puppeteer test showed no captcha on this IP — but
 * vanilla puppeteer's automation markers (navigator.webdriver=true,
 * missing chrome object, cdc_ keys) might be why DataDome didn't even
 * bother showing the captcha. Our stealth patches remove those.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-infobars",
    "--window-size=1920,1080",
    "--disable-features=IsolateOrigins,site-per-process",
    "--disable-site-isolation-trials",
    "--lang=en-US,en",
  ],
  ignoreDefaultArgs: ["--enable-automation"],
});
try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(`
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    if (!window.chrome) {
      window.chrome = { app: {}, runtime: {}, loadTimes: function(){}, csi: function(){} };
    }
    try {
      var origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = function(parameters) {
        if (parameters && parameters.name === 'notifications') {
          return Promise.resolve({ state: 'prompt', onchange: null });
        }
        return origQuery(parameters);
      };
    } catch(e) {}
    Object.defineProperty(navigator, 'languages', { get: function() { return Object.freeze(['en-US', 'en']); } });
    try { delete window.__puppeteer_evaluation_script__; } catch(e) {}
    try {
      for (var key of Object.keys(window)) {
        if (key.startsWith('$cdc_') || key.startsWith('cdc_')) {
          try { delete window[key]; } catch(e2) {}
        }
      }
    } catch(e) {}
  `);
  await page.setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36");

  console.log("Step 1: /sf (warmup)...");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 4000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);

  console.log("\nStep 2: /search — WATCH BROWSER for slider or success...");
  try {
    await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch (e: any) { console.log(`  nav: ${e.message}`); }

  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 3000));
    let s: any;
    try {
      s = await page.evaluate(() => ({
        url: location.href,
        title: document.title,
        bodyLen: document.body?.textContent?.length ?? 0,
        hasSlider: !!document.querySelector('.sliderContainer, .captcha__human__captcha-container'),
        hasYelpContent: !!document.querySelector('[data-hypernova-key], .search-result-list, [class*=SearchResult]'),
        hasPizzaText: (document.body?.textContent ?? '').toLowerCase().includes('pizza') &&
                     (document.body?.textContent?.length ?? 0) > 10000,
      }));
    } catch (e: any) {
      console.log(`  t=${i*3}s [navigation in flight: ${e.message.slice(0, 60)}]`);
      await new Promise(r => setTimeout(r, 2000));
      continue;
    }
    console.log(`  t=${i*3}s url=${s.url.slice(0,70)} title="${s.title.slice(0,40)}" body=${s.bodyLen} slider=${s.hasSlider} yelp=${s.hasYelpContent} pizza=${s.hasPizzaText}`);
    if (s.hasYelpContent || s.hasPizzaText) { console.log("✅ YELP LOADED!"); break; }
    if (s.hasSlider) { console.log("🎯 SLIDER APPEARED"); }
  }
  console.log("\n--- Final cookies ---");
  const cookies = await page.cookies();
  for (const c of cookies) if (c.name === 'datadome') console.log(`  datadome=${c.value.slice(0,40)}...`);
} finally { await browser.close(); }
process.exit(0);
