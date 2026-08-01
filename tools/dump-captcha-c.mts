/**
 * Dump the captcha page we get for rt:'c' path (HeadlessChrome UA).
 * Check if it's auto-verify (captchaCallback fires) or hardblock.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const base = getDefaultProfile();
const profile = {
  ...base,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.0.0 Safari/537.36",
  secChUa: '"Not-A.Brand";v="24", "Chromium";v="146"',
  userAgentData: {
    ...base.userAgentData,
    uaFullVersion: "146.0.0.0",
    fullVersionList: [
      { brand: "Not-A.Brand", version: "24.0.0.0" },
      { brand: "Chromium", version: "146.0.0.0" },
    ],
  },
};

const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
console.log(`config: rt=${cfg.rt} t=${cfg.t}`);

if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);

const captchaUrl =
  `https://${cfg.host}/captcha/` +
  `?initialCid=${encodeURIComponent(cfg.cid)}` +
  `&hash=${encodeURIComponent(cfg.hsh)}` +
  `&cid=${encodeURIComponent(cfg.cookie ?? cfg.cid)}` +
  `&t=${encodeURIComponent(cfg.t ?? "bv")}` +
  `&referer=${encodeURIComponent(origin)}` +
  `&s=${cfg.s ?? ""}` +
  (cfg.e ? `&e=${cfg.e}` : "") +
  `&dm=cd`;

const r2 = await engineFetch(captchaUrl, {
  profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000,
});
const h2 = await r2.response.text();
fs.writeFileSync("/tmp/yelp-captcha-c.html", h2);
console.log(`captcha status=${r2.response.status} len=${h2.length}`);
console.log("has captchaCallback:", h2.includes("captchaCallback"));
console.log("has ddCaptchaEncodedPayload:", h2.includes("ddCaptchaEncodedPayload"));
console.log("has hardblock:", h2.includes("hardblock"));
console.log("has responseType:", h2.match(/responseType\s*=\s*['"](\w+)/)?.[1]);
console.log("has auto:", h2.toLowerCase().includes("automatic"));
console.log("has slider:", h2.includes("slider") || h2.includes("Press & Hold"));
console.log("html saved: /tmp/yelp-captcha-c.html");
process.exit(0);
