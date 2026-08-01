/**
 * Trace IntersectionObserver wiring more carefully.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const html = `<!DOCTYPE html><html><body><div id="t" style="width:160px;height:120px;">target</div></body></html>`;

const result = await renderPage({
  html,
  url: "https://x.local/",
  profile,
  cookieJar: new CookieJar(),
  timeout: 5_000,
  scriptTimeout: 3_000,
  evaluation: {
    expression: `
      const wait = () => new Promise((r) => setTimeout(r, 0));
      const log = [];
      log.push("start");

      // Check whether IntersectionObserver is the patched class
      const ioClass = window.IntersectionObserver;
      log.push("ioClass.name=" + (ioClass.name || "<anon>"));
      log.push("hasIO=" + (typeof ioClass));
      log.push("ioToString head=" + String(ioClass).slice(0, 100));

      let firedCount = 0;
      const target = document.getElementById("t");
      const o1 = new ioClass((entries, observer) => {
        firedCount += entries.length;
        log.push("fired with " + entries.length + " entries");
        for (const e of entries) {
          log.push("entry isIntersecting=" + e.isIntersecting + " ratio=" + e.intersectionRatio);
        }
      });
      log.push("observer created. has _refresh=" + (typeof o1._refresh));
      o1.observe(target);
      log.push("observed");

      // Try to flush microtasks via queueMicrotask
      await Promise.resolve();
      log.push("after Promise.resolve");

      await wait();
      log.push("after wait1, firedCount=" + firedCount);

      // Try manually invoking _refresh (if accessible)
      if (typeof o1._refresh === "function") {
        log.push("manually calling _refresh");
        o1._refresh();
        log.push("after manual _refresh, firedCount=" + firedCount);
      }
      return log;
    `,
  },
});

const log = (result as any).evaluationResult as string[];
for (const l of log ?? []) console.log(l);
