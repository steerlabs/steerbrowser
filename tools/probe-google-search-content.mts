import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { writeFileSync } from "fs";

const jar = new CookieJar();
const r = await chromeFetch("https://www.google.com/search?q=steerbrowser", {
  profile: getDefaultProfile(), cookieJar: jar, timeout: 15_000,
});
const html = await r.response.text();
console.log("status:", r.response.status);
console.log("body bytes:", html.length);
console.log("\n=== Checking for content patterns ===");
console.log("contains 'consent':", /consent|preferences/i.test(html));
console.log("contains 'CAPTCHA':", /CAPTCHA|captcha/.test(html));
console.log("contains 'unusual traffic':", /unusual traffic|automated queries/i.test(html));
console.log("contains 'CLIENT-SIDE':", /CLIENT-SIDE|/.test(html));
console.log("\n=== first 1500 chars ===");
console.log(html.slice(0, 1500));

writeFileSync("/tmp/google-search.html", html);
console.log("\nsaved /tmp/google-search.html");
