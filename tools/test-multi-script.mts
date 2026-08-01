import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const html = `<!doctype html><html><head>
<script>window.__A='a';console.log('A ran');</script>
<script>window.__B='b';console.log('B ran');</script>
</head><body>
<script>window.__C='c';console.log('C ran');</script>
</body></html>`;

const rt = new PageRuntime();
await rt.load({
  html, url: "https://example.com/",
  profile: getDefaultProfile(), cookieJar: new CookieJar(),
  timeout: 20_000, captureNetwork: false,
});
for (let i = 0; i < 2; i++) await rt.render({ scriptTimeout: 3000, skipExtraction: true });
const r = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({ A: window.__A, B: window.__B, C: window.__C });` },
});
await rt.close();
console.log((r as any).evaluationResult);
process.exit(0);
