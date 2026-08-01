import { chromium } from "playwright-core";
const URL = process.env.PROBE_URL ?? "https://html.duckduckgo.com/html?q=opensteer";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
try {
  await page.goto(URL, { waitUntil: "load", timeout: 30000 });
} catch (e: any) {
  console.log("goto FAIL", e.message);
}
const data = await page.evaluate(() => ({
  documentTitle: document.title,
  titleEl: document.querySelector("title")?.textContent ?? null,
  titleElInnerText: (document.querySelector("title") as HTMLTitleElement | null)?.innerText ?? null,
  headInnerHTMLLen: document.head?.innerHTML?.length ?? -1,
  headHasTitle: !!document.querySelector("title"),
  url: location.href,
})).catch((e) => ({ error: e.message }));
console.log(JSON.stringify(data, null, 2));
await browser.close();
