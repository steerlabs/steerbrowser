/**
 * Fetch the /captcha/?t=bv page and dump its HTML to understand what
 * JS it runs and whether we can trigger auto-verify in PageRuntime.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getXhrDebugLog } from "../src/network/interceptor.js";

const profile = selectProfile(1);
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;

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

const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h2 = await r2.response.text();

const runtime = new PageRuntime();
await runtime.load({ html: h2, url: interstitialUrl, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
for (let i = 0; i < 6; i++) {
  await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
  await new Promise((r) => setTimeout(r, 1500));
}
await runtime.close();

const postEntry = getXhrDebugLog().find((e) => e.url.includes("/interstitial/") && (e as any).method === "POST");
if (!postEntry) { console.error("no POST"); process.exit(1); }
const parsed = JSON.parse((postEntry as any).responseBody!);
console.log("POST response view:", parsed.view, "cookie set:", !!parsed.cookie);
const captchaUrl = parsed.url as string;
console.log("captcha url:", captchaUrl);

if (parsed.cookie) jar.setDocumentCookie(`https://${cfg.host}`, parsed.cookie);

// Now fetch the captcha page and dump it
const r3 = await engineFetch(captchaUrl, { profile, cookieJar: jar, referrer: interstitialUrl, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h3 = await r3.response.text();
fs.writeFileSync("/tmp/yelp-captcha-bv.html", h3);
console.log("captcha html saved: /tmp/yelp-captcha-bv.html");
console.log("size:", h3.length);

// Quick summary of scripts
const scriptTags = (h3.match(/<script[^>]*>[\s\S]*?<\/script>/g) ?? []);
console.log("script tags:", scriptTags.length);
scriptTags.forEach((s, i) => {
  const src = s.match(/src="([^"]+)"/)?.[1];
  const inlineLen = src ? 0 : s.length;
  console.log(`  [${i}] src=${src ?? "(inline)"} inlineLen=${inlineLen}`);
});

// Look for key patterns
console.log("\nhas captchaCallback:", h3.includes("captchaCallback"));
console.log("has ddCaptchaEncodedPayload:", h3.includes("ddCaptchaEncodedPayload"));
console.log("has /captcha/check:", h3.includes("/captcha/check"));
console.log("has Automatic verification:", h3.toLowerCase().includes("automatic") || h3.toLowerCase().includes("autoverify"));
console.log("has 'Press & Hold':", h3.includes("Press & Hold") || h3.includes("press & hold"));

process.exit(0);
