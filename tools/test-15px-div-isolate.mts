/**
 * Isolate which CSS property of the captcha's DIV causes Chrome to return 0px height.
 */
import puppeteer from "puppeteer";

const tests = [
  { name: "all-unset only", style: "all: unset; display: block; width: 15px; height: 15px;" },
  { name: "+overflow:scroll", style: "all: unset; display: block; width: 15px; height: 15px; overflow: scroll;" },
  { name: "+visibility:hidden", style: "all: unset; display: block; width: 15px; height: 15px; overflow: scroll; visibility: hidden;" },
  { name: "+plain transform", style: "all: unset; display: block; width: 15px; height: 15px; overflow: scroll; visibility: hidden; transform: rotate(45deg);" },
  { name: "+full transform", style: "all: unset; display: block; width: 15px; height: 15px; overflow: scroll; visibility: hidden; transform: perspective(var(--x6)) rotate3d(var(--x0), var(--x1), var(--x2), var(--x7)) scale3d(var(--x3), var(--x4), var(--x5)) rotateX(var(--x8)) translateZ(var(--x6)); --x0: 9.65; --x1: 8.23; --x2: 7.90; --x3: 6.67; --x4: 7.60; --x5: 14.01; --x6: 0.04px; --x7: 7.07deg; --x8: 5.52turn;" },
  { name: "no all-unset, full transform", style: "display: block; width: 15px; height: 15px; overflow: scroll; visibility: hidden; transform: perspective(var(--x6)) rotate3d(var(--x0), var(--x1), var(--x2), var(--x7)) scale3d(var(--x3), var(--x4), var(--x5)) rotateX(var(--x8)) translateZ(var(--x6)); --x0: 9.65; --x1: 8.23; --x2: 7.90; --x3: 6.67; --x4: 7.60; --x5: 14.01; --x6: 0.04px; --x7: 7.07deg; --x8: 5.52turn;" },
];
const harness = `<!doctype html><html><head></head><body><script>
window.__r = [];
var tests = ${JSON.stringify(tests)};
for (var t of tests) {
  var d = document.createElement("div");
  d.style.cssText = t.style;
  document.body.appendChild(d);
  var cs = getComputedStyle(d);
  window.__r.push({ name: t.name, height: cs.height, width: cs.width, display: cs.display });
  document.body.removeChild(d);
}
</script></body></html>`;

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-15px-isolate"] });
try {
  const page = await browser.newPage();
  await page.setContent(harness);
  await new Promise((r) => setTimeout(r, 1000));
  const r = await page.evaluate(() => (window as any).__r);
  for (const e of r) console.log(`  ${e.name.padEnd(40)}: width=${e.width.padEnd(8)} height=${e.height.padEnd(8)} display=${e.display}`);
} finally {
  await browser.close();
}
process.exit(0);
