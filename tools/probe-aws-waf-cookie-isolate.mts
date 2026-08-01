/**
 * After the impit cookie-crumbling fix, engineFetch retry with full cookie
 * jar still 202s while Node fetch with bkng+aws-waf-token returns 200. Our
 * renderer accumulates extra cookies (bkng_sso_auth, pcm_consent). Test
 * each combination to find the toxic one.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

console.log("=== Solve challenge ===");
const first = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const html1 = await first.response.text();
await renderPage({
  html: html1, url: "https://www.booking.com/", profile, cookieJar,
  timeout: 30_000, scriptTimeout: 25_000, captureNetwork: false,
});

const allCookies = cookieJar.getCookies();
console.log("All cookies:", allCookies.map((c) => c.name).join(", "));
const wafCookie = allCookies.find((c) => c.name === "aws-waf-token");
const bkngCookie = allCookies.find((c) => c.name === "bkng");
const ssoCookie = allCookies.find((c) => c.name === "bkng_sso_auth");
const pcmCookie = allCookies.find((c) => c.name === "pcm_consent");

if (!wafCookie) {
  console.error("No aws-waf-token cookie!");
  process.exit(1);
}

async function testWith(label: string, picks: string[]) {
  const jar = new CookieJar();
  const subset = allCookies.filter((c) => picks.includes(c.name));
  (jar as any).cookies = subset.map((c) => ({ ...c }));
  try {
    const r = await engineFetch("https://www.booking.com/", {
      profile, cookieJar: jar, referrer: "", timeout: 30_000,
      proxy: null, proxyBridgeUrl: null, method: "GET",
      destination: "document", redirect: "manual", userActivation: true,
    });
    const html = await r.response.text();
    console.log(`  [${label.padEnd(40)}] status=${r.response.status} bytes=${html.length}`);
  } catch (e: any) {
    console.log(`  [${label.padEnd(40)}] ERROR: ${e?.message}`);
  }
}

console.log("\n=== Cookie isolation tests (all use engineFetch) ===");
await testWith("only aws-waf-token", ["aws-waf-token"]);
await testWith("aws-waf-token + bkng", ["aws-waf-token", "bkng"]);
await testWith("aws-waf-token + bkng_sso_auth", ["aws-waf-token", "bkng_sso_auth"]);
await testWith("aws-waf-token + pcm_consent", ["aws-waf-token", "pcm_consent"]);
await testWith("aws-waf-token + bkng + bkng_sso", ["aws-waf-token", "bkng", "bkng_sso_auth"]);
await testWith("aws-waf-token + bkng + pcm_consent", ["aws-waf-token", "bkng", "pcm_consent"]);
await testWith("aws-waf-token + bkng_sso + pcm", ["aws-waf-token", "bkng_sso_auth", "pcm_consent"]);
await testWith("ALL FOUR", ["aws-waf-token", "bkng", "bkng_sso_auth", "pcm_consent"]);
