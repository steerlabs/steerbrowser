/**
 * Reddit-only render test to trace the iframe crash.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const url = "https://www.reddit.com/r/programming/";

const jar = new CookieJar();
const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 25_000 });
const raw = await r.response.text();
console.log(`raw status=${r.response.status} bytes=${raw.length}`);

try {
  const result = await renderPage({
    html: raw,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 20_000,
    scriptTimeout: 12_000,
  });
  const rendered = (result as any).html ?? "";
  console.log(`rendered ok bytes=${rendered.length}`);
  console.log(`warnings: ${(result as any).warnings?.length ?? 0}`);
  if ((result as any).warnings?.length) {
    for (const w of (result as any).warnings) console.log(`  - ${String(w).slice(0, 200)}`);
  }
} catch (e: any) {
  console.log(`render ERROR: ${e?.message?.slice(0, 300)}`);
  console.log(e?.stack?.slice(0, 1500));
}
