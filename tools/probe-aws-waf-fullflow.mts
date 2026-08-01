/**
 * End-to-end AWS WAF check: chromeFetch must produce a 200 final document
 * after solving booking.com's challenge and retrying with the token.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const t0 = Date.now();
let attempt = 0;
const result = await chromeFetch("https://www.booking.com/", {
  profile,
  cookieJar,
  referrer: "",
  timeout: 60_000,
  proxy: null,
  proxyBridgeUrl: null,
});
const ms = Date.now() - t0;
const html = await result.response.text();

console.log(`status=${result.response.status} bytes=${html.length} elapsed=${ms}ms final=${result.finalUrl}`);
console.log(`title=${(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "").slice(0, 100)}`);

const markers = ["awsWafCookieDomainList", "challenge.js", "AwsWafIntegration"];
for (const m of markers) {
  if (html.includes(m)) console.log(`  STILL has marker: ${m}`);
}

console.log(`\ncookies (${cookieJar.getCookies().length}):`);
for (const c of cookieJar.getCookies()) {
  console.log(`  ${c.name}=${c.value.slice(0, 60)}... domain=${c.domain}`);
}
