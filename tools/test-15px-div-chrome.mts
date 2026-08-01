/**
 * Test the captcha's measurement DIV in real Chrome to confirm what
 * getComputedStyle.height should be.
 */
import puppeteer from "puppeteer";

const html = `<!doctype html><html><head></head><body><script>
window.__r = null;
var d = document.createElement("div");
d.style.cssText = "all: unset; display: block; width: 15px; height: 15px; overflow: scroll; visibility: hidden; transform: perspective(var(--x6)) rotate3d(var(--x0), var(--x1), var(--x2), var(--x7)) scale3d(var(--x3), var(--x4), var(--x5)) rotateX(var(--x8)) translateZ(var(--x6)); --x0: 9.65; --x1: 8.23; --x2: 7.90; --x3: 6.67; --x4: 7.60; --x5: 14.01; --x6: 0.04px; --x7: 7.07deg; --x8: 5.52turn";
document.body.appendChild(d);
var cs = getComputedStyle(d);
window.__r = {
  height: cs.height,
  width: cs.width,
  display: cs.display,
  overflow: cs.overflow,
  transform: cs.transform,
  position: cs.position,
  fontFamily: cs.fontFamily,
  fontSize: cs.fontSize,
  ua: navigator.userAgent
};
</script></body></html>`;

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-15px-div"], defaultViewport: { width: 1280, height: 800 } });
try {
  const page = await browser.newPage();
  await page.setContent(html);
  await new Promise((r) => setTimeout(r, 1000));
  const r = await page.evaluate(() => (window as any).__r);
  console.log("Chrome real:");
  console.log(JSON.stringify(r, null, 2));
} finally {
  await browser.close();
}
process.exit(0);
