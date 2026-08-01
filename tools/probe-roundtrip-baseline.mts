/**
 * Baseline: feed simple static HTML through the renderer and see what
 * round-trips losslessly. No external JS, no fetches.
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();

const TESTS: Array<{ name: string; html: string }> = [
  {
    name: "minimal",
    html: `<!DOCTYPE html><html lang="en"><head><title>Hi</title></head><body><h1>Hello</h1></body></html>`,
  },
  {
    name: "with comment",
    html: `<!DOCTYPE html><html lang="en"><head></head><body><!-- a comment --><h1>X</h1></body></html>`,
  },
  {
    name: "inline script that mutates DOM",
    html: `<!DOCTYPE html><html lang="en"><head></head><body><h1 id=x>orig</h1><script>document.getElementById('x').textContent='mutated'</script></body></html>`,
  },
  {
    name: "html attributes",
    html: `<!DOCTYPE html><html lang="en" data-foo="bar" class="root"><head><title>T</title></head><body data-baz="qux">B</body></html>`,
  },
  {
    name: "noscript with meta-refresh",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body><noscript><meta http-equiv="refresh" content="0;url=/elsewhere"><div>Please enable JS</div></noscript><h1>Real</h1></body></html>`,
  },
  {
    name: "script.write replaces document",
    html: `<!DOCTYPE html><html><head><title>T</title></head><body><h1 id=before>before</h1><script>document.open(); document.write('<!doctype html><html lang=fr><head><title>NEW</title></head><body><div id=after>after</div></body></html>'); document.close();</script></body></html>`,
  },
];

async function run(t: { name: string; html: string }) {
  const result = await renderPage({
    html: t.html,
    url: "https://example.com/",
    profile,
    cookieJar: new CookieJar(),
    timeout: 5_000,
    scriptTimeout: 3_000,
  });
  const rendered = (result as any).html ?? "";
  console.log(`\n=== ${t.name} ===`);
  console.log(`input  (${t.html.length}b): ${t.html}`);
  console.log(`output (${rendered.length}b): ${rendered}`);
}

for (const t of TESTS) {
  try { await run(t); }
  catch (e: any) {
    console.log(`\n=== ${t.name} === ERROR: ${e?.message?.slice(0, 200)}`);
  }
}
