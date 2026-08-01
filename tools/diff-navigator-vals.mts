/**
 * Compare every navigator value the captcha hashes for factor=0 between
 * our runtime and real Chrome.
 */
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const html = `<!doctype html><html><body><script>
(function(){
  var c = new OffscreenCanvas(1,1).getContext("webgl");
  var ext = c.getExtension("WEBGL_debug_renderer_info");
  var glvd = c.getParameter(ext.UNMASKED_VENDOR_WEBGL);
  var glrd = c.getParameter(ext.UNMASKED_RENDERER_WEBGL);
  window.__r = {
    ua: navigator.userAgent,
    hc: navigator.hardwareConcurrency,
    pf: navigator.platform,
    mob: navigator.userAgentData ? navigator.userAgentData.mobile : "NA",
    lgs: JSON.stringify(navigator.languages),
    onL: navigator.onLine,
    glvd: glvd,
    glrd: glrd,
  };
  window.__envJson = JSON.stringify(window.__r);
})();
</script></body></html>`;

console.log("=== ours ===");
const rt = new PageRuntime();
await rt.load({ html, url: "http://localhost/", profile: getDefaultProfile(), timeout: 30_000 });
const ours = await rt.render({ scriptTimeout: 0, evaluation: { expression: "return JSON.stringify(window.__r)" } });
await rt.close();
const oursObj = JSON.parse(String((ours as any).evaluationResult));
console.log(JSON.stringify(oursObj, null, 2));

console.log("\n=== chrome ===");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-nav-diff"] });
try {
  const page = await browser.newPage();
  await page.setContent(html);
  await new Promise(r => setTimeout(r, 1000));
  const chr = await page.evaluate(() => (window as any).__r);
  console.log(JSON.stringify(chr, null, 2));
} finally {
  await browser.close();
}
process.exit(0);
