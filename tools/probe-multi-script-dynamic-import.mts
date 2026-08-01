/**
 * Verify multi-script dynamic-import doesn't crash, and verify each
 * script ran by mutating the DOM.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const html = `<!DOCTYPE html><html><head>
<script>
  window.__aImporter = () => import("./mod-a.js");
  document.documentElement.setAttribute("data-a", "ok");
</script>
<script>
  window.__bImporter = () => import("./mod-b.js");
  document.documentElement.setAttribute("data-b", "ok");
</script>
<script>
  window.__cImporter = () => import("./mod-c.js");
  document.documentElement.setAttribute("data-c", "ok");
</script>
<script>
  document.documentElement.setAttribute(
    "data-probe",
    JSON.stringify({hasA: typeof window.__aImporter, hasB: typeof window.__bImporter, hasC: typeof window.__cImporter})
  );
</script>
</head><body><h1>multi-script test</h1></body></html>`;

const result = await renderPage({
  html,
  url: "https://example.com/",
  profile,
  cookieJar: new CookieJar(),
  timeout: 5_000,
  scriptTimeout: 3_000,
});
const rendered = (result as any).html ?? "";
console.log("warnings:", (result as any).warnings);
console.log("");
const dataA = rendered.match(/data-a="([^"]*)"/)?.[1];
const dataB = rendered.match(/data-b="([^"]*)"/)?.[1];
const dataC = rendered.match(/data-c="([^"]*)"/)?.[1];
const dataProbe = rendered.match(/data-probe="([^"]*)"/)?.[1];
console.log(`data-a: ${dataA}`);
console.log(`data-b: ${dataB}`);
console.log(`data-c: ${dataC}`);
console.log(`data-probe: ${dataProbe}`);
