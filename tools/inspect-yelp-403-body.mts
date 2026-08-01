import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await engineFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000,
});
const body = await r.response.text();
console.log("status:", r.response.status);
console.log("len:", body.length);
console.log("rt match:", /rt['"]?\s*[:=]\s*['"]([a-z])['"]/i.exec(body)?.[1]);
console.log("body:");
console.log(body);
process.exit(0);
