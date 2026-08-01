/**
 * Test rendered content extraction quality on diverse SPA / SSR sites.
 * Compare raw HTML vs rendered HTML — does rendering ADD or SHRINK content?
 * Memory says Google search shrinks 90k→16k after our renderer runs.
 * Test that hypothesis on more sites.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();

const SITES = [
  { url: "https://news.ycombinator.com/", expect: "ssr" },
  { url: "https://www.bbc.com/news", expect: "ssr" },
  { url: "https://github.com/torvalds/linux", expect: "ssr" },
  { url: "https://stackoverflow.com/questions/tagged/javascript", expect: "ssr" },
  { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript", expect: "ssr-with-js" },
  { url: "https://www.reddit.com/r/programming/", expect: "spa" },
];

interface Result {
  url: string;
  rawBytes: number;
  renderedBytes: number;
  rawWords: number;
  renderedWords: number;
  rawLinks: number;
  renderedLinks: number;
  ratio: number;
  expect: string;
  ok: boolean;
}

function countWords(html: string): number {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .split(/\s+/).filter(w => w.length > 0).length;
}

function countLinks(html: string): number {
  return (html.match(/<a\s[^>]*href=/gi) ?? []).length;
}

// Top-level error trap so one crash doesn't kill the whole batch.
process.on("uncaughtException", (e) => {
  console.log(`  UNCAUGHT ${String(e).slice(0, 200)}`);
});
process.on("unhandledRejection", (e) => {
  console.log(`  UNHANDLED ${String(e).slice(0, 200)}`);
});

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  console.log(`\n>>> ${site.url}`);
  try {
    const r = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 15_000 });
    const raw = await r.response.text();
    if (raw.length < 1000) {
      console.log(`  raw too small (${raw.length}b), skip`);
      continue;
    }
    let renderedHtml = "";
    try {
      const t0 = Date.now();
      const rendered = await Promise.race([
        renderPage({
          html: raw, url: site.url, profile, cookieJar: jar,
          timeout: 30_000, scriptTimeout: 12_000, captureNetwork: false,
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("render-wallclock")), 60_000)),
      ]);
      console.log(`  render took ${Date.now() - t0}ms`);
      renderedHtml = (rendered as any).html ?? "";
    } catch (re: any) {
      console.log(`  render-error: ${String(re?.message ?? re).slice(0, 100)}`);
      continue;
    }
    const result: Result = {
      url: site.url, expect: site.expect,
      rawBytes: raw.length, renderedBytes: renderedHtml.length,
      rawWords: countWords(raw), renderedWords: countWords(renderedHtml),
      rawLinks: countLinks(raw), renderedLinks: countLinks(renderedHtml),
      ratio: renderedHtml.length / raw.length,
      ok: false,
    };
    // SPA: rendered should grow significantly
    // SSR: rendered should be similar (~0.95 to 1.5x)
    // Failure mode: rendered shrinks below 0.5x
    if (site.expect === "spa") {
      result.ok = result.ratio > 1.2;  // Should expand
    } else {
      result.ok = result.ratio > 0.5;  // Shouldn't catastrophically shrink
    }
    results.push(result);
    const tag = result.ok ? "OK" : "BAD";
    console.log(
      `  ${tag} raw=${result.rawBytes}b/${result.rawWords}w/${result.rawLinks}links  ` +
      `rendered=${result.renderedBytes}b/${result.renderedWords}w/${result.renderedLinks}links  ` +
      `ratio=${result.ratio.toFixed(2)}x`
    );
  } catch (e: any) {
    console.log(`  ERR ${e?.message?.slice(0, 80)}`);
  }
}

console.log("\n=== SUMMARY ===");
for (const r of results) {
  const tag = r.ok ? "OK " : "BAD";
  console.log(`${tag} ${r.expect.padEnd(13)} ${r.url.slice(0, 50).padEnd(50)} ratio=${r.ratio.toFixed(2)}x  ${r.rawBytes}→${r.renderedBytes}b  ${r.rawWords}→${r.renderedWords}w  ${r.rawLinks}→${r.renderedLinks}links`);
}
const ok = results.filter(r => r.ok).length;
console.log(`\n${ok}/${results.length} sites preserve content after rendering`);

const shrinkers = results.filter(r => r.ratio < 0.5);
if (shrinkers.length) {
  console.log(`\nWORST SHRINKERS:`);
  for (const r of shrinkers) {
    console.log(`  ${r.url}: ${r.rawBytes}→${r.renderedBytes}b (${r.ratio.toFixed(2)}x)`);
  }
}
