import http from "node:http";
import puppeteer from "puppeteer";
const server = http.createServer((_, res) => res.end('<html><body></body></html>'));
server.listen(8771, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8771/");
  const out = await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(window, "chrome");
    return {
      configurable: d?.configurable,
      writable: d?.writable,
      enumerable: d?.enumerable,
      hasValue: "value" in (d ?? {}),
    };
  });
  console.log(JSON.stringify(out));
} finally { await browser.close(); server.close(); }
process.exit(0);
