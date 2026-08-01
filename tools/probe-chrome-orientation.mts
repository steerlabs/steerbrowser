import http from "node:http";
import puppeteer from "puppeteer";
const server = http.createServer((_, res) => res.end("<html><body></body></html>"));
server.listen(8767, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8767/");
  const out = await page.evaluate(() => ({
    'screen.orientation.type': screen.orientation?.type,
    'screen.orientation.angle': screen.orientation?.angle,
    'screen.width': screen.width,
    'screen.height': screen.height,
    'innerWidth': innerWidth,
    'innerHeight': innerHeight,
    'devicePixelRatio': devicePixelRatio,
    'colorDepth': screen.colorDepth,
    'media:cg:srgb': matchMedia('(color-gamut: srgb)').matches,
    'media:cg:p3': matchMedia('(color-gamut: p3)').matches,
    'media:dr:standard': matchMedia('(dynamic-range: standard)').matches,
    'media:dr:high': matchMedia('(dynamic-range: high)').matches,
  }));
  console.log(JSON.stringify(out, null, 2));
} finally { await browser.close(); server.close(); }
process.exit(0);
