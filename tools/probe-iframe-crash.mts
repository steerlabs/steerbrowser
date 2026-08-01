/**
 * Minimal repro of the Reddit iframe origin crash.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const TESTS: Array<{ name: string; html: string }> = [
  {
    name: "static iframe with src",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body>
<iframe src="https://example.com/" width="200" height="100"></iframe>
</body></html>`,
  },
  {
    name: "static iframe with srcdoc",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body>
<iframe srcdoc="<p>hello</p>"></iframe>
</body></html>`,
  },
  {
    name: "dynamic iframe insertion",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body>
<div id="host"></div>
<script>
  const f = document.createElement('iframe');
  f.src = 'https://example.com/foo';
  document.getElementById('host').appendChild(f);
</script>
</body></html>`,
  },
  {
    name: "dynamic iframe with srcdoc",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body>
<div id="host"></div>
<script>
  const f = document.createElement('iframe');
  f.srcdoc = '<p>inner</p>';
  document.getElementById('host').appendChild(f);
</script>
</body></html>`,
  },
];

for (const t of TESTS) {
  try {
    const result = await renderPage({
      html: t.html,
      url: "https://example.com/",
      profile,
      cookieJar: new CookieJar(),
      timeout: 5_000,
      scriptTimeout: 3_000,
    });
    const rendered = (result as any).html ?? "";
    console.log(`\n=== ${t.name} === OK (${rendered.length}b)`);
    console.log(`warnings: ${JSON.stringify((result as any).warnings)}`);
  } catch (e: any) {
    console.log(`\n=== ${t.name} === ERROR: ${e?.message?.slice(0, 200)}`);
  }
}
