/**
 * Verify that the Request constructor inside PageRuntime's VM realm resolves
 * relative URL strings against the document base URL, matching Chrome.
 *
 * Before the fix: `new Request("/")` inside the VM threw
 *   TypeError: Failed to parse URL from /
 * because happy-dom's Request delegates to undici which requires absolute
 * URLs. Real Chrome resolves against document.baseURI per WHATWG Fetch §6.2.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const runtime = new PageRuntime();

const html = `<!doctype html><html><head><title>probe</title></head><body></body></html>`;
await runtime.load({
  html,
  url: "https://www.yelp.com/sf",
  profile,
  cookieJar: jar,
  timeout: 30000,
  responseHeaders: { "content-type": "text/html" },
});

const probe = await runtime.render({
  scriptTimeout: 10000,
  evaluation: {
    expression: `
      var out = {};
      try {
        var r1 = new Request("/");
        out.relativeRoot = r1.url;
      } catch (e) { out.relativeRootError = String(e && e.message || e); }

      try {
        var r2 = new Request("/search?find_desc=pizza");
        out.relativePath = r2.url;
      } catch (e) { out.relativePathError = String(e && e.message || e); }

      try {
        var r3 = new Request("https://api.example.com/absolute");
        out.absolute = r3.url;
      } catch (e) { out.absoluteError = String(e && e.message || e); }

      try {
        var r4 = new Request(new Request("https://www.yelp.com/a"));
        out.cloneFromRequest = r4.url;
      } catch (e) { out.cloneFromRequestError = String(e && e.message || e); }

      try {
        var r5 = new Request(new URL("https://www.yelp.com/b"));
        out.fromURL = r5.url;
      } catch (e) { out.fromURLError = String(e && e.message || e); }

      out.baseURI = document.baseURI;
      out.locationHref = location.href;
      return JSON.stringify(out);
    `,
    timeout: 8000,
  },
});

console.log(probe.evaluationResult);
await runtime.close();
process.exit(0);
