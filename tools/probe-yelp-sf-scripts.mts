/**
 * Inspect script-142/143/etc. in Yelp /sf HTML to understand ordering.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();

// Parse script tags and their ordering.
const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
let m: RegExpExecArray | null;
let idx = 0;
const results: Array<{ idx: number; type: string; src: string; preview: string; len: number }> = [];
while ((m = scriptRe.exec(html)) !== null) {
  idx += 1;
  const attrs = m[1];
  const body = m[2];
  const typeMatch = /\btype=["']([^"']+)["']/i.exec(attrs);
  const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(attrs);
  const type = typeMatch ? typeMatch[1] : "classic";
  const src = srcMatch ? srcMatch[1] : "(inline)";
  const previewSrc = body.slice(0, 200).replace(/\s+/g, " ").trim();
  if (body.includes("initReactComponents") || src.includes("module_yelp-frontend_shared") || body.includes("__LOADABLE_LOADED_CHUNKS__")) {
    results.push({ idx, type, src, preview: previewSrc, len: body.length });
  }
}
for (const r of results) {
  console.log(`#${r.idx} type=${r.type} src=${r.src.slice(0, 100)} len=${r.len}`);
  console.log(`   preview: ${r.preview.slice(0, 200)}`);
}
process.exit(0);
