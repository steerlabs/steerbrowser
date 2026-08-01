import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
try {
  await page.goto("https://duckduckgo.com/?q=opensteer", { waitUntil: "load", timeout: 30000 });
} catch (e: any) {
  console.log("goto FAIL", e.message);
}
const data = await page.evaluate(() => ({
  documentTitle: document.title,
  headInnerHTML: document.head?.innerHTML?.slice(0, 400) ?? "<no head>",
  titleElContent: document.querySelector("title")?.textContent ?? "<no title el>",
  url: location.href,
  bodyStart: document.body?.textContent?.slice(0, 200) ?? "<no body>",
}));
console.log(JSON.stringify(data, null, 2));
await browser.close();
