/**
 * Diagnose why window.scrollTo doesn't actually move scrollY.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const html = `<!DOCTYPE html><html><body style="margin:0; min-height:2600px;">
<div id="t" style="width:160px;height:120px;">target</div>
<div style="height:2400px;"></div>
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
      log.push("body.scrollHeight=" + document.body.scrollHeight);
      log.push("documentElement.scrollHeight=" + document.documentElement.scrollHeight);
      log.push("innerHeight=" + window.innerHeight);
      log.push("scrollY before=" + window.scrollY);
      log.push("scrollTo type=" + typeof window.scrollTo);
      log.push("scrollTo str=" + String(window.scrollTo).slice(0, 200));
      log.push("scrollTo length=" + window.scrollTo?.length);
      try {
        const ret = window.scrollTo(0, 1400);
        log.push("scrollTo ret=" + ret);
      } catch (e) {
        log.push("scrollTo threw: " + String(e));
      }
      log.push("scrollY after scrollTo(1400)=" + window.scrollY);
      log.push("__steerScrollState.y=" + window.__steerScrollState?.y);
      window.scrollTo(0, 200);
      log.push("scrollY after scrollTo(200)=" + window.scrollY);
      const t = document.getElementById("t");
      log.push("t.getBoundingClientRect.top=" + t.getBoundingClientRect().top);
      return log;
    `,
  },
});

const log = (result as any).evaluationResult as string[];
for (const l of log ?? []) console.log(l);
