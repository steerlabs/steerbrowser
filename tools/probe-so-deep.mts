import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();

const t0 = Date.now();
await page.goto("https://stackoverflow.com/", { waitUntil: "load", timeout: 30000 });
console.log("page.goto ms=", Date.now() - t0);

// Probe via multiple paths
const title1 = await page.title();
console.log("page.title():", JSON.stringify(title1));

const title2 = await page.evaluate(() => document.title);
console.log("evaluate(document.title):", JSON.stringify(title2));

const titleElText = await page.evaluate(() => {
  const t = document.querySelector("title");
  return t ? t.textContent : null;
});
console.log("query title element textContent:", JSON.stringify(titleElText));

const headChildrenCount = await page.evaluate(() => document.head?.children?.length ?? -1);
console.log("head.children.length:", headChildrenCount);

const bodyLen = await page.evaluate(() => document.body?.innerHTML?.length ?? -1);
console.log("body.innerHTML.length:", bodyLen);

const url = page.url();
console.log("page.url():", url);

const headOuterHtml = (await page.evaluate(() => document.head?.outerHTML ?? "")).slice(0, 500);
console.log("head outerHTML[0..500]:", headOuterHtml);

await browser.close();
