/**
 * Locate module 968665 in shared-fa9d8bd0 bundle and dump how page_view
 * is dispatched (what triggers the r("event", "page_view", n) call).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

const sharedUrl = Array.from(html.matchAll(/<script[^>]*src="([^"]+shared-fa9d8bd0[^"]+)"/g))[0]?.[1];
if (!sharedUrl) { console.log("shared-fa9d8bd0 not found"); process.exit(1); }
console.log("Shared bundle URL:", sharedUrl);
const abs = sharedUrl.startsWith("http") ? sharedUrl : new URL(sharedUrl, "https://www.yelp.com/sf").href;
const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
const code = await res.response.text();

// Find module 968665
const idx = code.indexOf("968665(e,t,r)");
console.log(`\n968665 at pos ${idx}`);
if (idx < 0) { process.exit(1); }

// Print ~2500 chars of module
const modCode = code.slice(idx, idx + 2500);
console.log("\n=== 968665 module body ===");
console.log(modCode);

// Find callers
console.log("\n=== Callers of r(968665) ===");
const re = /r\s*\(\s*968665\s*\)/g;
let m;
while ((m = re.exec(code)) !== null) {
  const pos = m.index;
  console.log(`At ${pos}: ${code.slice(Math.max(0, pos - 200), pos + 100).replace(/\s+/g, " ")}`);
  console.log("---");
}

// Also search for uses via .A (the exported symbol)
console.log("\n=== Modules that import 968665 ===");
const impRe = /=r\s*\(\s*968665\s*\)/g;
while ((m = impRe.exec(code)) !== null) {
  const pos = m.index;
  console.log(`At ${pos}: ${code.slice(Math.max(0, pos - 150), pos + 400).replace(/\s+/g, " ")}`);
  console.log("---");
}
process.exit(0);
