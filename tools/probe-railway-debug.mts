import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const r = await chromeFetch("https://railway.app/", { profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 15_000 });
console.log("status:", r.response.status);
console.log("finalUrl:", r.finalUrl);
console.log("redirectHops:", JSON.stringify(r.redirectHops?.map(h => ({ url: h.url, status: h.status, location: h.headers.location })), null, 2));
console.log("ALL response headers:");
r.response.headers.forEach((v, k) => console.log(`  ${k}: ${v.slice(0, 200)}`));
console.log("location header (lowercased):", r.response.headers.get("location"));
console.log("location header (Location):", r.response.headers.get("Location"));
