/**
 * Test if extending the renderer lifetime gives us more telemetry calls
 * and a server-accepted token.
 *
 * The bootstrap script ends with:
 *   AwsWafIntegration.getToken().then(() => window.location.href = newHref);
 *
 * Real Chrome navigates and keeps making SDK telemetry on the protected page.
 * Our renderer terminates after the navigation assignment. Extending
 * scriptTimeout gives the in-flight telemetry loop more wall time.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch } from "../src/browser/fetch.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const first = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const html1 = await first.response.text();
console.log(`fresh fetch: ${first.response.status} ${html1.length}b`);

const result = await renderPage({
  html: html1,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 60_000,
  scriptTimeout: 55_000, // extended
  captureNetwork: true,
});

const log = (result as any).networkLog?.entries ?? [];
console.log(`\n=== Network log (${log.length} entries) ===`);
for (const e of log) {
  const url = e.url.length > 100 ? `...${e.url.slice(-95)}` : e.url;
  console.log(`  ${e.method} ${e.status ?? "?"} ${url}`);
}

const token = cookieJar.getCookies().find((c) => c.name === "aws-waf-token");
console.log(`\nfinal token: ${token?.value?.slice(0, 60)}...`);

// Test the token
const retry = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const r1html = await retry.response.text();
console.log(`\nretry: ${retry.response.status} ${r1html.length}b`);
console.log(`has challenge.js: ${r1html.includes("challenge.js")}`);
