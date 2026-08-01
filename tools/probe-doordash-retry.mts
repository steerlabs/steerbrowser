import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();
const jar = new CookieJar();

async function hit(label: string, url: string) {
  const t0 = Date.now();
  const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 12_000 });
  const body = await r.response.text();
  console.log(label, "->", r.response.status, "bytes:", body.length, "ms:", Date.now() - t0);
  console.log("  request headers:", JSON.stringify(r.requestHeaders));
  console.log("  cookies in jar after:", JSON.stringify(jar.serialize()).slice(0, 400));
  console.log("  response set-cookie:", r.response.headers.get("set-cookie")?.slice(0, 200));
  console.log("  critical-ch:", r.response.headers.get("critical-ch")?.slice(0, 200));
  console.log("  cf-mitigated:", r.response.headers.get("cf-mitigated"));
}

await hit("FIRST", "https://www.doordash.com/");
console.log("---");
await hit("SECOND", "https://www.doordash.com/");
