/**
 * Diff our engineFetch retry vs Node native fetch retry. The token is now
 * valid (Node's fetch returns 200), but engineFetch retry returns 202.
 *
 * Likely difference: extra cookies (bkng=...) or extra headers our
 * Chrome-emulating fetch sends that real Chrome wouldn't on a first-load
 * with just the aws-waf-token cookie.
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
  html: html1,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 25_000,
  captureNetwork: false,
});
const wafCookie = cookieJar.getCookies().find((c) => c.name === "aws-waf-token");
console.log(`token: ${wafCookie?.value?.slice(0, 60)}...`);

console.log("\n=== Test 1: engineFetch retry (fails with 202) ===");
const r1 = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const r1html = await r1.response.text();
console.log(`  status=${r1.response.status} bytes=${r1html.length}`);
console.log(`  request headers (sent):`);
for (const [k, v] of Object.entries(r1.requestHeaders ?? {})) {
  console.log(`    ${k}: ${(v as string).slice(0, 1500)}`);
}

console.log("\n=== Test 2: engineFetch with ONLY aws-waf-token cookie ===");
const cookieJar2 = new CookieJar();
// Filter to just the aws-waf-token from cookieJar
for (const c of cookieJar.getCookies()) {
  if (c.name !== "aws-waf-token") continue;
  // Reuse the original cookie object so name/value/domain/path/etc. preserve
  (cookieJar2 as any).cookies = [{ ...c }];
}
console.log(`  cookieJar2 cookies: ${cookieJar2.getCookies().map((c) => c.name).join(",")}`);
const r2 = await engineFetch("https://www.booking.com/", {
  profile, cookieJar: cookieJar2, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const r2html = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${r2html.length}`);
console.log(`  request headers:`);
for (const [k, v] of Object.entries(r2.requestHeaders ?? {})) {
  console.log(`    ${k}: ${(v as string).slice(0, 1500)}`);
}

console.log("\n=== Test 3: Node native fetch (only aws-waf-token) ===");
try {
  const nr = await fetch("https://www.booking.com/", {
    headers: {
      "User-Agent": profile.userAgent,
      "Cookie": `aws-waf-token=${wafCookie?.value}`,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
      "Accept-Language": "en-US,en;q=0.9",
    },
    redirect: "manual",
  });
  console.log(`  status=${nr.status}`);
  const txt = await nr.text();
  console.log(`  bytes=${txt.length}, has challenge: ${txt.includes("challenge.js")}`);
} catch (e: any) {
  console.log(`  err: ${e?.message}`);
}

console.log("\n=== Test 4: Node native fetch (bkng + aws-waf-token, like our engineFetch) ===");
const bkngCookie = cookieJar.getCookies().find((c) => c.name === "bkng");
try {
  const nr = await fetch("https://www.booking.com/", {
    headers: {
      "User-Agent": profile.userAgent,
      "Cookie": `bkng=${bkngCookie?.value}; aws-waf-token=${wafCookie?.value}`,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
      "Accept-Language": "en-US,en;q=0.9",
    },
    redirect: "manual",
  });
  console.log(`  status=${nr.status}`);
  const txt = await nr.text();
  console.log(`  bytes=${txt.length}, has challenge: ${txt.includes("challenge.js")}`);
} catch (e: any) {
  console.log(`  err: ${e?.message}`);
}
