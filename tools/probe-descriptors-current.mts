// Inspect the actual descriptor shape that scripts running in our renderer
// see for navigator/document/location/etc. Compares against documented Chrome
// 147 expectations.
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(0);
const html = `<!DOCTYPE html><html><body><script>
  const out = {};
  const props = ["navigator","document","location","history","screen","performance","localStorage","sessionStorage","chrome","top","self","window","parent","frames","length","innerWidth","innerHeight","outerWidth","outerHeight","scrollX","scrollY","pageXOffset","pageYOffset","origin"];
  for (const p of props) {
    let walk = window;
    let depth = 0;
    let found = null;
    while (walk && depth < 8) {
      const d = Object.getOwnPropertyDescriptor(walk, p);
      if (d) { found = { d, depth, ctor: walk.constructor && walk.constructor.name }; break; }
      walk = Object.getPrototypeOf(walk);
      depth++;
    }
    if (!found) { out[p] = "NOT FOUND"; continue; }
    const kind = found.d.get || found.d.set ? "accessor" : "data";
    out[p] = {
      kind,
      depth: found.depth,
      ctor: found.ctor,
      configurable: found.d.configurable,
      enumerable: found.d.enumerable,
      hasGet: !!found.d.get,
      hasSet: !!found.d.set,
    };
  }
  window.__descriptorReport = out;
</script></body></html>`;

const r = await renderPage({
  html, url: "https://x.test/",
  profile, cookieJar: new CookieJar(),
  timeout: 5000, scriptTimeout: 4000, captureNetwork: false,
  evaluation: { expression: "JSON.stringify(window.__descriptorReport, null, 2)" }
});
console.log(r.evaluation);
process.exit(0);
