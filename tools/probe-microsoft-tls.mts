import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

for (const url of [
  "https://office.com/",
  "https://outlook.live.com/",
  "https://msteams.com/",
  "https://login.microsoft.com/",
]) {
  const jar = new CookieJar();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 8_000 });
    const body = await r.response.text();
    console.log(`${url} => ${r.response.status} ${body.length}b`);
  } catch (e: any) {
    const m = String(e?.message ?? "");
    let kind = "?";
    if (m.includes("IllegalParameter")) kind = "IllegalParameter";
    else if (m.includes("ConnectionReset")) kind = "ConnectionReset";
    else if (m.includes("dns error")) kind = "DNS";
    else if (m.includes("aborted")) kind = "aborted";
    else kind = m.slice(0, 100);
    console.log(`${url.padEnd(35)} ${kind}`);
  }
}
