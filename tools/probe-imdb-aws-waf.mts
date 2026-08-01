/**
 * Trace whether the generic JS challenge handler runs on imdb's AWS WAF
 * challenge — if it does and the retry still fails, we need to inspect
 * what the AWS WAF JS expects (WASM, postMessage flow, captcha-bridge).
 */
import { Impit } from "impit";
import { writeFileSync } from "fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

console.log("=== STEP 1: Raw fetch via impit (no challenge handling) ===");
const c = new Impit({ browser: "chrome" });
const r1 = await c.fetch("https://www.imdb.com/", { method: "GET" });
const html1 = await r1.text();
console.log(`status=${r1.status} bodyBytes=${html1.length}`);
console.log(`has captcha-bridge: ${/captcha-bridge|awswaf/i.test(html1)}`);
console.log(`has window.gokus: ${/gokus|forceCaptcha/i.test(html1)}`);
console.log(`first 400 chars:\n${html1.slice(0, 400)}`);

writeFileSync("/tmp/imdb-aws-waf.html", html1);
console.log(`saved to /tmp/imdb-aws-waf.html`);

console.log("\n=== STEP 2: chromeFetch with generic JS handler ===");
const profile = getDefaultProfile();
const jar = new CookieJar();
const t0 = Date.now();
try {
  const r = await chromeFetch("https://www.imdb.com/", { profile, cookieJar: jar, timeout: 30_000 });
  const body = await r.response.text();
  console.log(`status=${r.response.status} bodyBytes=${body.length} ms=${Date.now() - t0}`);
  console.log(`cookies after: ${jar.getCookies().map(c => c.name).join(",")}`);
} catch (e: any) {
  console.log(`ERR ${e?.message?.slice(0, 100)}`);
}
