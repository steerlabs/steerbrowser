/**
 * Probe Error.stack via an inline <script> in the page HTML so the
 * frames use the page URL as filename — this is the path the DD SDK
 * goes through in production.
 */
import { renderPage } from '../../src/renderer/engine.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { getProfileById, getDefaultProfile } from '../../src/fingerprint/profiles.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? getDefaultProfile();

const html = `<!doctype html><html><head></head><body>
<script>
  (() => {
    const result = { probe: "error-stack-inline" };
    try {
      const err = new Error("from-inline-script");
      result.stack = err.stack;
    } catch (e) { result.err = String(e); }
    try {
      function a() { return b(); }
      function b() { return c(); }
      function c() { return new Error("deep"); }
      const err = a();
      result.deepStack = err.stack;
    } catch (e) { result.deepErr = String(e); }
    try {
      const inner = eval("(function inner() { return new Error('eval-nested'); })()");
      result.evalNestedStack = inner.stack;
    } catch (e) { result.evalErr = String(e); }
    window.__probeResult = result;
  })();
</script>
</body></html>`;

const result = await renderPage({
  html,
  url: 'https://example.com/probe.html',
  profile,
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 20_000,
  evaluation: { expression: 'return window.__probeResult;', timeout: 5000 },
});
console.log(JSON.stringify(result.evaluationResult, null, 2));
process.exit(0);
