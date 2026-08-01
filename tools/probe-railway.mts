import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const r = await chromeFetch("https://railway.app/", { profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 15_000 });
const body = await r.response.text();
console.log("status:", r.response.status, "bytes:", body.length);
console.log("title:", body.match(/<title[^>]*>([^<]*)/)?.[1]);
console.log("location header:", r.response.headers.get("location"));
console.log("server:", r.response.headers.get("server"));
console.log("content-type:", r.response.headers.get("content-type"));
console.log("body preview:");
console.log(body.slice(0, 800));
