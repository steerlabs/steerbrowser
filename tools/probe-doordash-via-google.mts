import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

console.log("=== test 1: address-bar (no referer) ===");
{
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.doordash.com/", { profile, cookieJar: jar, timeout: 15000 });
  const body = await r.response.text();
  console.log("status:", r.response.status, "bytes:", body.length, "cf-mit:", r.response.headers.get("cf-mitigated"));
}

console.log("=== test 2: from-Google referer (Sec-Fetch-Site=cross-site) ===");
{
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.doordash.com/", {
    profile,
    cookieJar: jar,
    timeout: 15000,
    referrer: "https://www.google.com/",
    extraHeaders: { "Sec-Fetch-Site": "cross-site" },
  });
  const body = await r.response.text();
  console.log("status:", r.response.status, "bytes:", body.length, "cf-mit:", r.response.headers.get("cf-mitigated"));
  console.log("request headers:", JSON.stringify(r.requestHeaders));
}
