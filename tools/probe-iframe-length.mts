/**
 * Probe what window.length sees in VM after frames are installed.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const html = `<!DOCTYPE html><html>
<body>
  <iframe id="a" srcdoc="<p>a</p>"></iframe>
  <iframe id="b" srcdoc="<p>b</p>"></iframe>
  <iframe id="c" srcdoc="<p>c</p>"></iframe>
</body></html>`;

const result = await renderPage({
  html,
  url: "https://x.local/",
  profile,
  cookieJar: new CookieJar(),
  timeout: 5_000,
  scriptTimeout: 3_000,
  evaluation: {
    expression: `
      const log = [];
      log.push("typeof window.length=" + typeof window.length);
      log.push("window.length=" + window.length);
      log.push("Object.getOwnPropertyDescriptor desc=" + JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "length")));
      // Try deleting and reading from proto
      delete globalThis.length;
      log.push("after delete: window.length=" + globalThis.length);
      log.push("after delete: own desc=" + JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "length")));
      return log;
    `,
  },
});

const log = (result as any).evaluationResult as string[];
for (const l of log ?? []) console.log(l);
