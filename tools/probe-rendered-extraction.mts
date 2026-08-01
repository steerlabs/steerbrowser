/**
 * Test content extraction AFTER rendering the page through our engine.
 * This is what the browser does end-to-end: fetch HTML, render JS, extract.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();

async function fetchAndRender(url: string) {
  const jar = new CookieJar();
  const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 25_000 });
  const html = await r.response.text();
  if (r.response.status >= 400) return { html, rendered: html, ok: false, status: r.response.status };
  // Try rendering
  try {
    const result = await renderPage({
      html,
      url: r.finalUrl,
      profile,
      cookieJar: jar,
      timeout: 20_000,
      scriptTimeout: 12_000,
      captureNetwork: false,
    });
    const rendered = (result as any).html ?? (result as any).serializedHtml ?? html;
    return { html, rendered, ok: true, status: r.response.status };
  } catch (e: any) {
    return { html, rendered: html, ok: false, status: r.response.status, err: e?.message };
  }
}

const TESTS = [
  { url: "https://www.google.com/search?q=steerbrowser", check: (h: string) => /steerbrowser|<h3/i.test(h) },
  { url: "https://www.theverge.com/", check: (h: string) => /article|hed-link|c-entry-box/i.test(h) },
  { url: "https://www.reddit.com/r/programming/", check: (h: string) => /\/r\/programming\/comments\//i.test(h) },
];

for (const t of TESTS) {
  console.log(`\n=== ${t.url} ===`);
  const t0 = Date.now();
  const result = await fetchAndRender(t.url);
  console.log(`status=${result.status} raw=${result.html.length}b rendered=${result.rendered.length}b ms=${Date.now() - t0}`);
  console.log(`raw matches: ${t.check(result.html)}`);
  console.log(`rendered matches: ${t.check(result.rendered)}`);
  if (result.err) console.log(`render err: ${result.err.slice(0, 100)}`);
}
