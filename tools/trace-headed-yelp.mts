/**
 * Capture all captcha-delivery traffic (requests + responses) during a
 * successful headed Chrome pass of /search.
 */
import puppeteer from "puppeteer";
const browser = await puppeteer.launch({
  headless: false,
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const events: any[] = [];
  page.on("request", (req) => {
    const u = req.url();
    if (u.includes("captcha-delivery") || u.includes("yelp.com/search")) {
      events.push({ type: "REQ", method: req.method(), url: u, headers: req.headers(), postData: req.postData()?.slice(0, 400) });
    }
  });
  page.on("response", async (res) => {
    const u = res.url();
    if (u.includes("captcha-delivery") || u.includes("yelp.com/search")) {
      let body = "";
      try { body = (await res.text()).slice(0, 800); } catch {}
      events.push({ type: "RES", url: u, status: res.status(), body });
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await new Promise(r => setTimeout(r, 15000));
  const html = await page.content();
  const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
  console.log(`FINAL: biz=${biz}`);
  for (const e of events) {
    console.log("---");
    console.log(`${e.type} ${e.method ?? ""} ${e.url}`);
    if (e.headers) console.log("  headers:", JSON.stringify(e.headers));
    if (e.postData) console.log("  postData:", e.postData);
    if (e.status) console.log("  status:", e.status);
    if (e.body) console.log("  body:", e.body);
  }
} finally { await browser.close(); }
process.exit(0);
