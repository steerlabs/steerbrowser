import http from "node:http";
import puppeteer from "puppeteer";
const server = http.createServer((_, res) => res.end("<html></html>"));
server.listen(8768, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8768/");
  const out = await page.evaluate(() => {
    const props = ['MediaSourceHandle', 'RTCEncodedAudioFrame', '__REACT_DEVTOOLS_GLOBAL_HOOK__', 'ShadowRealm', 'HTMLSlotElement', 'DetachedViewControlEvent', 'GeolocationPosition', 'SiteBoundCredential', 'MediaSource', 'WebTransport', 'GPUSupportedLimits', 'ToggleEvent'];
    const result: any = {};
    for (const p of props) result[p] = (p in window);
    return result;
  });
  console.log(JSON.stringify(out, null, 2));
} finally { await browser.close(); server.close(); }
process.exit(0);
