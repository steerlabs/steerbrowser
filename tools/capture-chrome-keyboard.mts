import http from "node:http";
import puppeteer from "puppeteer";
const server = http.createServer((_, res) => res.end("<html><body></body></html>"));
server.listen(8765, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8765/");
  const layout = await page.evaluate(async () => {
    if (!(navigator as any).keyboard) return { error: "no keyboard" };
    const m = await (navigator as any).keyboard.getLayoutMap();
    return Array.from(m.entries());
  });
  console.log(JSON.stringify(layout, null, 2));
} finally { await browser.close(); server.close(); }
process.exit(0);
