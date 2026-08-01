import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const r = await chromeFetch("https://railway.com/", { profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 15_000 });
const body = await r.response.text();
console.log("status:", r.response.status, "bytes:", body.length, "finalUrl:", r.finalUrl);
console.log("title:", body.match(/<title[^>]*>([^<]*)/)?.[1]);
console.log("redirectHops:", JSON.stringify(r.redirectHops?.map(h => ({ url: h.url, status: h.status, loc: h.headers.location })), null, 2));
