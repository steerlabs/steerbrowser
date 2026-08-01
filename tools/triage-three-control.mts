/**
 * Real-Chrome control test for the 3 sites. If real puppeteer-Chrome on the
 * SAME IP also gets blocked, the failure isn't a fingerprint bug — it's
 * either IP-class or a vendor flow we can solve in our challenge solver.
 */
import puppeteer from "puppeteer";

const TARGETS = [
  { url: "https://www.tripadvisor.com/", expect: "DataDome 403" },
  { url: "https://www.hilton.com/", expect: "Akamai 2.5KB" },
  { url: "https://www.doordash.com/", expect: "CF 403" },
];

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  for (const tgt of TARGETS) {
    console.log(`\n▶ ${tgt.url}  (our stack: ${tgt.expect})`);
    try {
      const resp = await page.goto(tgt.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      const status = resp?.status() ?? -1;
      const title = await page.title();
      const bodyLen = (await page.content()).length;
      const isBlocked = status === 403 ||
        title.toLowerCase().includes("access denied") ||
        title === "tripadvisor.com" ||
        bodyLen < 5000;
      console.log(`  real-chrome [${status}]  title="${title.slice(0, 60)}"  body=${bodyLen}b  ${isBlocked ? "🚫 blocked" : "✅ ok"}`);

      // Wait a beat to let any challenge JS run
      await new Promise(r => setTimeout(r, 5000));
      const finalTitle = await page.title();
      const finalBodyLen = (await page.content()).length;
      const finalUrl = page.url();
      const finalBlocked = finalTitle.toLowerCase().includes("access denied") ||
        finalTitle === "tripadvisor.com" ||
        finalBodyLen < 5000;
      console.log(`  after-5s   title="${finalTitle.slice(0, 60)}"  body=${finalBodyLen}b  url=${finalUrl}  ${finalBlocked ? "🚫 still blocked" : "✅ resolved"}`);
    } catch (e: any) {
      console.log(`  ERR: ${e.message}`);
    }
  }
} finally {
  await browser.close();
  process.exit(0);
}
