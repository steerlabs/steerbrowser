import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const jar = new CookieJar();
const r = await chromeFetch("https://stackoverflow.com/", { profile: getDefaultProfile(), cookieJar: jar, timeout: 15_000 });
console.log("status:", r.response.status);
console.log("location:", r.response.headers.get("location"));
console.log("set-cookie:", r.response.headers.get("set-cookie")?.slice(0, 200));
const allHeaders: string[] = [];
for (const [k, v] of r.response.headers) allHeaders.push(`${k}: ${v.slice(0, 80)}`);
console.log("all headers:");
allHeaders.forEach(h => console.log("  " + h));
const body = await r.response.text();
console.log("body bytes:", body.length);
console.log("body first 500:", body.slice(0, 500));
