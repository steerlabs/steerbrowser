import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const html = `<!doctype html><html><body><script>
window.__results = {};
try {
  // Standard scrollbar-width probe: div with overflow:scroll
  var d = document.createElement("div");
  d.style.cssText = "position:absolute;overflow:scroll;width:100px;height:100px;visibility:hidden;";
  document.body.appendChild(d);
  window.__results.offsetMinusClient = (d.offsetWidth - d.clientWidth) + "px";
  window.__results.offsetWidth = d.offsetWidth;
  window.__results.clientWidth = d.clientWidth;
  window.__results.scrollWidth = d.scrollWidth;
  window.__results.windowMinusDoc = (window.innerWidth - document.documentElement.clientWidth) + "px";
  document.body.removeChild(d);
} catch (e) { window.__results.error = e.message; }
</script></body></html>`;

const rt = new PageRuntime();
await rt.load({ html, url: "http://localhost/test", profile: getDefaultProfile(), timeout: 30_000 });
const probe = await rt.render({
  scriptTimeout: 0,
  evaluation: { expression: `return JSON.stringify(window.__results)` },
});
await rt.close();
console.log("our scrollbar probe:", JSON.parse(String((probe as any).evaluationResult)));
process.exit(0);
