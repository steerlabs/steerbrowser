import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();

const t0 = Date.now();
page.on("framenavigated", (f) => console.log(`t=${Date.now() - t0} framenavigated ${f.url()}`));
page.on("load", () => console.log(`t=${Date.now() - t0} load fired`));
page.on("domcontentloaded", () => console.log(`t=${Date.now() - t0} domcontentloaded fired`));

try {
  await page.goto("https://stackoverflow.com/", { waitUntil: "commit", timeout: 30000 });
  console.log(`t=${Date.now() - t0} page.goto returned`);
} catch (e: any) {
  console.log(`t=${Date.now() - t0} page.goto FAIL: ${e.message.split("\n")[0]}`);
}
await browser.close();
