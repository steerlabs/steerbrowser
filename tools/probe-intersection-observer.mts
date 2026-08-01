/**
 * Probe IntersectionObserver firing behavior to understand why
 * style-layout test "re-fires IntersectionObserver when scrolling"
 * never gets any events.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const html = `<!DOCTYPE html><html><body style="margin:0; min-height: 2600px;">
<div id="target" style="width:160px; height:120px;">target</div>
<div style="height:2400px;"></div>
</body></html>`;

const result = await renderPage({
  html,
  url: "https://fixtures.local/io.html",
  profile,
  cookieJar: new CookieJar(),
  timeout: 5_000,
  scriptTimeout: 3_000,
  evaluation: {
    expression: `
      const wait = () => new Promise((r) => setTimeout(r, 0));
      const target = document.getElementById("target");
      const events = [];
      const events2 = [];
      // Simple observer with no threshold
      const o1 = new IntersectionObserver((entries) => {
        for (const e of entries) events.push({iI: e.isIntersecting, ir: e.intersectionRatio.toFixed(2)});
      });
      o1.observe(target);
      // Observer with threshold 0.5
      const o2 = new IntersectionObserver((entries) => {
        for (const e of entries) events2.push({iI: e.isIntersecting, ir: e.intersectionRatio.toFixed(2)});
      }, {threshold: 0.5});
      o2.observe(target);
      await wait();
      const afterFirstWait = {events: [...events], events2: [...events2]};
      window.scrollTo(0, 1400);
      await wait();
      return {
        targetRect: target.getBoundingClientRect(),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollY: window.scrollY,
        afterFirstWait,
        afterScroll: {events, events2}
      };
    `,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
