import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-search-fresh"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();
  const responseLog: any[] = [];
  page.on("response", (res) => {
    const url = res.url();
    if (url.includes("yelp.com") || url.includes("captcha-delivery")) {
      responseLog.push({ url: url.slice(0, 140), status: res.status() });
    }
  });
  const r = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  console.log(`main response: status=${r?.status()} url=${page.url()}`);
  await new Promise((s) => setTimeout(s, 5000));
  const html = await page.content();
  console.log(`html len: ${html.length}, challenge: ${html.includes("captcha-delivery") || html.includes("DataDome")}`);
  console.log(`title: ${await page.title()}`);
  console.log("\nresponse log:");
  for (const r of responseLog.slice(0, 30)) console.log(`  ${r.status} ${r.url}`);
} finally {
  await browser.close();
}
process.exit(0);
