/**
 * Capture ox.ac.uk CF challenge body — see if this is managed challenge
 * or simpler IUAM that might be solvable.
 */
import { writeFileSync } from "fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();
const jar = new CookieJar();

const r = await chromeFetch("https://www.ox.ac.uk/", { profile, cookieJar: jar, timeout: 15_000 });
const body = await r.response.text();

console.log(`status=${r.response.status} bytes=${body.length}`);
console.log(`headers:`);
for (const [k, v] of r.response.headers.entries()) {
  if (/^(cf-|server|x-|set-cookie)/i.test(k)) {
    console.log(`  ${k}: ${v.slice(0, 200)}`);
  }
}

const markers = {
  "cf-mitigated:challenge": r.response.headers.get("cf-mitigated") === "challenge",
  "managed-challenge-form": /\/cdn-cgi\/challenge-platform/i.test(body),
  "iuam-form": /<form[^>]*id=["']challenge-form["']/i.test(body),
  "turnstile": /turnstile/i.test(body),
  "ray-id": /Ray ID/i.test(body),
  "verifying": /verifying you are human/i.test(body),
  "cf-clearance-cookie": /cf_clearance/i.test(r.response.headers.get("set-cookie") ?? ""),
};
console.log(`\nMarkers:`);
for (const [k, v] of Object.entries(markers)) {
  console.log(`  ${k}: ${v}`);
}

writeFileSync("/tmp/ox-cf.html", body);
console.log(`\nbody (mid):`);
console.log(body.slice(2000, 3500));
