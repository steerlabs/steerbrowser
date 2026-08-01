import puppeteer from "puppeteer";

const tests = [
  { name: "overflow:scroll w=15", style: "display:block;width:15px;height:15px;overflow:scroll;" },
  { name: "overflow:auto w=15", style: "display:block;width:15px;height:15px;overflow:auto;" },
  { name: "overflow:scroll w=30", style: "display:block;width:30px;height:30px;overflow:scroll;" },
  { name: "overflow:scroll w=100", style: "display:block;width:100px;height:100px;overflow:scroll;" },
  { name: "overflow-x:scroll only", style: "display:block;width:15px;height:15px;overflow-x:scroll;" },
  { name: "overflow-y:scroll only", style: "display:block;width:15px;height:15px;overflow-y:scroll;" },
  { name: "overflow:hidden w=15", style: "display:block;width:15px;height:15px;overflow:hidden;" },
  { name: "no overflow w=15", style: "display:block;width:15px;height:15px;" },
  { name: "border-box overflow:scroll w=30", style: "box-sizing:border-box;display:block;width:30px;height:30px;overflow:scroll;" },
];
const harness = `<!doctype html><html><body><script>
window.__r = [];
var tests = ${JSON.stringify(tests)};
for (var t of tests) {
  var d = document.createElement("div");
  d.style.cssText = t.style;
  document.body.appendChild(d);
  var cs = getComputedStyle(d);
  window.__r.push({ name: t.name, height: cs.height, width: cs.width, overflow: cs.overflow, overflowX: cs.overflowX, overflowY: cs.overflowY, boxSizing: cs.boxSizing });
  document.body.removeChild(d);
}
</script></body></html>`;
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-overflow-scrollbar"] });
try {
  const page = await browser.newPage();
  await page.setContent(harness);
  await new Promise((r) => setTimeout(r, 500));
  const r = await page.evaluate(() => (window as any).__r);
  for (const e of r) console.log(`  ${e.name.padEnd(40)}: w=${e.width.padEnd(8)} h=${e.height.padEnd(8)} overflow=${e.overflow.padEnd(20)} ox=${e.overflowX} oy=${e.overflowY} bs=${e.boxSizing}`);
} finally {
  await browser.close();
}
process.exit(0);
