import http from "node:http";
import puppeteer from "puppeteer";
const server = http.createServer((_, res) => res.end("<html><body></body></html>"));
server.listen(8766, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8766/");
  const result = await page.evaluate(() => {
    const tests = {};
    tests['typeof window.h'] = typeof (window as any).h;
    tests['"h" in window'] = ('h' in window);
    tests['window.Summarizer'] = typeof (window as any).Summarizer;
    tests['Summarizer.availability'] = (window as any).Summarizer && typeof (window as any).Summarizer.availability;
    tests['any built-in starting with h'] = Object.getOwnPropertyNames(window).filter(n => n.startsWith('h')).slice(0, 10);
    // Do a promise test
    if ((window as any).Summarizer && typeof (window as any).Summarizer.availability === 'function') {
      return (window as any).Summarizer.availability().then(v => ({...tests, 'Summarizer.availability()': v}));
    }
    return tests;
  });
  console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); server.close(); }
process.exit(0);
