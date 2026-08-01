import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

const SITES: Array<{label: string; url: string}> = [
  { label: "imdb", url: "https://www.imdb.com/" },
  { label: "amazon", url: "https://www.amazon.com/" },
  { label: "wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser" },
  { label: "ddg", url: "https://duckduckgo.com/?q=opensteer" },
  { label: "google", url: "https://www.google.com/" },
  { label: "stackoverflow", url: "https://stackoverflow.com/" },
  { label: "github", url: "https://github.com/" },
  { label: "twitch", url: "https://www.twitch.tv/" },
  { label: "twitter", url: "https://x.com/" },
  { label: "youtube", url: "https://www.youtube.com/" },
  { label: "bbc", url: "https://www.bbc.com/" },
  { label: "airbnb", url: "https://www.airbnb.com/" },
  { label: "nytimes", url: "https://www.nytimes.com/" },
  { label: "reddit", url: "https://www.reddit.com/" },
  { label: "yelp", url: "https://www.yelp.com/sf" },
  { label: "ebay", url: "https://www.ebay.com/" },
  { label: "doordash", url: "https://www.doordash.com/" },
  { label: "linkedin", url: "https://www.linkedin.com/" },
  { label: "medium", url: "https://medium.com/" },
  { label: "instagram", url: "https://www.instagram.com/" },
  { label: "pinterest", url: "https://www.pinterest.com/" },
  { label: "tiktok", url: "https://www.tiktok.com/" },
  { label: "discord", url: "https://discord.com/" },
  { label: "spotify", url: "https://open.spotify.com/" },
  { label: "etsy", url: "https://www.etsy.com/" },
  { label: "walmart", url: "https://www.walmart.com/" },
  { label: "target", url: "https://www.target.com/" },
  { label: "bestbuy", url: "https://www.bestbuy.com/" },
  { label: "zillow", url: "https://www.zillow.com/" },
  { label: "indeed", url: "https://www.indeed.com/" },
  { label: "stripe", url: "https://stripe.com/" },
  { label: "vercel", url: "https://vercel.com/" },
  { label: "shopify", url: "https://www.shopify.com/" },
  { label: "wsj", url: "https://www.wsj.com/" },
  { label: "techcrunch", url: "https://techcrunch.com/" },
];

const browser = await chromium.connectOverCDP(WS);
const ctx = browser.contexts()[0] ?? (await browser.newContext());

let ok = 0, partial = 0, empty = 0, fail = 0;
const results: string[] = [];
for (const site of SITES) {
  const t0 = Date.now();
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  try {
    await page.goto(site.url, { waitUntil: "load", timeout: 18000 });
    // Poll up to 20s for the page to reach a rendered state (a>=5 or body>200)
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const probe = await page.evaluate(`(() => ({a: document.querySelectorAll('a').length, body: document.body?.innerText?.length || 0}))()`) as any;
      if (probe.a >= 5 && probe.body > 200) break;
    }
    const r = await page.evaluate(`(() => ({
      title: document.title.slice(0, 60),
      a: document.querySelectorAll('a').length,
      div: document.querySelectorAll('div').length,
      body: document.body?.innerText?.length || 0,
    }))()`) as any;
    const ms = Date.now() - t0;
    let status = "FAIL";
    if (r.a >= 5 && r.body > 200) { status = "OK"; ok++; }
    else if (r.a >= 1 || r.body > 100) { status = "PARTIAL"; partial++; }
    else { status = "EMPTY"; empty++; }
    const line = `[${site.label}] ${status} a=${r.a} div=${r.div} body=${r.body} title="${r.title}" ms=${ms}`;
    console.log(line);
    results.push(line);
  } catch (e: any) {
    fail++;
    const line = `[${site.label}] FAIL: ${(e.message||"").slice(0,100)}`;
    console.log(line);
    results.push(line);
  } finally {
    await page.close().catch(() => {});
  }
}

console.log(`\n=== ${ok} OK, ${partial} PARTIAL, ${empty} EMPTY, ${fail} FAIL / ${SITES.length} ===`);

await browser.close();
