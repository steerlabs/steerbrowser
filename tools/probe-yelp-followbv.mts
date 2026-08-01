/**
 * After the /interstitial/ POST returns view:captcha with a t=bv URL,
 * follow that URL and render it to let its auto-verify JS post to
 * /captcha/check. If /captcha/check accepts us, we get view:none.
 * This is the piece the current solver is skipping.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { renderPage } from "../src/renderer/engine.js";
import { getXhrDebugLog, resetXhrDebugLog } from "../src/network/interceptor.js";

const profile = selectProfile(1);
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

console.log("=== Step 1: cold fetch yelp ===");
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
console.log("status:", r1.response.status, "len:", h1.length);
const cfg = extractDataDomeConfig(h1);
if (!cfg?.host || !cfg?.cid) { console.error("no dd config"); process.exit(1); }

console.log("\n=== Step 2: GET /interstitial/ (iframe) ===");
const interstitialUrl =
  `https://${cfg.host}/interstitial/` +
  `?initialCid=${encodeURIComponent(cfg.cid)}` +
  `&hash=${encodeURIComponent(cfg.hsh)}` +
  `&cid=${encodeURIComponent(cfg.cookie ?? cfg.cid)}` +
  `&referer=${encodeURIComponent(origin)}` +
  `&s=${cfg.s ?? ""}` +
  (cfg.e ? `&e=${cfg.e}` : "") +
  `&b=${cfg.b ?? ""}` +
  `&dm=cd`;

resetXhrDebugLog();
const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h2 = await r2.response.text();
console.log("interstitial len:", h2.length, "status:", r2.response.status);

console.log("\n=== Step 3: render interstitial to trigger POST ===");
const rendered = await renderPage({
  html: h2,
  url: interstitialUrl,
  profile,
  cookieJar: jar,
  timeout: 35_000,
  scriptTimeout: 15_000,
  skipExtraction: true,
  captureNetwork: true,
});
console.log("render done");

// Find POST /interstitial/ response
const log = getXhrDebugLog();
const postEntry = log.find((e) => e.url.includes("/interstitial/") && (e as any).method === "POST");
if (!postEntry) { console.error("no POST /interstitial/ captured"); process.exit(1); }
const postBody = (postEntry as any).responseBody ?? "";
const parsed = JSON.parse(postBody);
console.log("POST response view:", parsed.view, " url:", (parsed.url ?? "").slice(0, 120));
console.log("ir codes:", new URL(parsed.url ?? "about:blank").searchParams.get("ir"));
console.log("dm:", new URL(parsed.url ?? "about:blank").searchParams.get("dm"));
if (parsed.cookie) jar.setDocumentCookie(`https://${cfg.host}`, parsed.cookie);

if (parsed.view === "none") { console.log("\n*** view=none, done ***"); process.exit(0); }
if (!parsed.url) { console.error("no url in response"); process.exit(1); }

console.log("\n=== Step 4: follow /captcha/?t=bv URL ===");
resetXhrDebugLog();
const r4 = await engineFetch(parsed.url, {
  profile, cookieJar: jar, referrer: interstitialUrl, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000,
});
const h4 = await r4.response.text();
console.log("captcha page status:", r4.response.status, " len:", h4.length);

console.log("\n=== Step 5: render captcha page ===");
const r5 = await renderPage({
  html: h4,
  url: parsed.url,
  profile,
  cookieJar: jar,
  timeout: 45_000,
  scriptTimeout: 20_000,
  skipExtraction: true,
  captureNetwork: true,
});
console.log("render done");

console.log("\n=== Step 6: check captcha traffic ===");
const entries = getXhrDebugLog().filter((e) => e.url.includes("captcha-delivery") || e.url.includes("/captcha/"));
for (const entry of entries) {
  const e: any = entry;
  console.log(`[${e.method ?? "GET"}] ${entry.url.slice(0, 120)}`);
  console.log("  status:", entry.status);
  const body = entry.responseBody ?? "";
  if (body.length < 600) console.log("  body:", body);
  else console.log("  body head:", body.slice(0, 400));
}

console.log("\n=== Step 7: verify yelp ===");
const r7 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h7 = await r7.response.text();
const biz = (h7.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log("status:", r7.response.status, " len:", h7.length, " biz:", biz, " dd:", h7.includes("captcha-delivery"));
process.exit(0);
