/**
 * Capture Incapsula challenge body from aaa.com to understand structure.
 * Incapsula = Imperva Bot Management (often _Incapsula_Resource cookies).
 */
import { writeFileSync } from "fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const url = "https://www.aaa.com/";

const t0 = Date.now();
const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 20_000 });
const body = await r.response.text();
const ms = Date.now() - t0;

console.log(`status=${r.response.status} ms=${ms} bytes=${body.length}`);
console.log(`headers:`);
for (const [k, v] of r.response.headers.entries()) {
  if (/incap|imperva|x-cdn|server|set-cookie/i.test(k)) {
    console.log(`  ${k}: ${v.slice(0, 200)}`);
  }
}

// Detect Incapsula markers
const markers = {
  "Incapsula_Resource": /Incapsula_Resource/i.test(body),
  "_iincap_session": /_iincap_session/i.test(body) || /incap_ses/i.test(body),
  "imperva": /imperva/i.test(body),
  "challenge.iframe": /<iframe[^>]+_Incapsula/i.test(body),
  "noscript-redirect": /<noscript>[^<]*<a[^>]+href[^>]*captcha/i.test(body),
  "obfuscated-js": /eval\(function\(p,a,c,k,e/i.test(body),
  "challenge-form": /<form[^>]+ROBOTS/i.test(body),
  "RBZID": /RBZID/i.test(body),
  "captcha-prompt": /please complete.*verification/i.test(body) || /unusual traffic/i.test(body),
};
console.log(`\nMarkers:`);
for (const [k, v] of Object.entries(markers)) {
  console.log(`  ${k}: ${v}`);
}

// Look for cookie patterns
const cookies = r.response.headers.get("set-cookie") ?? "";
console.log(`\nset-cookie: ${cookies.slice(0, 500)}`);

writeFileSync("/tmp/aaa-incapsula.html", body);
console.log(`\nbody preview (first 800):`);
console.log(body.slice(0, 800));

console.log(`\nbody preview (last 800):`);
console.log(body.slice(-800));
