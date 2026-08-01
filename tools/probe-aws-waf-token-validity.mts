/**
 * Test whether the token our renderer produces is valid by attempting
 * the request via our own engineFetch (TLS-correct) and via Node's stock fetch.
 *
 * The goal is to isolate: is the token bad, or does the retry path break
 * the token somehow (wrong cookie attachment, wrong headers, wrong URL)?
 */
import { engineFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

console.log("=== STEP 1: First fetch to fresh-fetch the challenge ===");
const first = await engineFetch("https://www.booking.com/", {
  profile,
  cookieJar,
  referrer: "",
  timeout: 30_000,
  proxy: null,
  proxyBridgeUrl: null,
  method: "GET",
  destination: "document",
  redirect: "manual",
  userActivation: true,
});
const html1 = await first.response.text();
console.log(`  status=${first.response.status} bytes=${html1.length}`);

console.log("\n=== STEP 2: Render challenge ===");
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
console.log(`  aws-waf-token=${wafCookie?.value?.slice(0, 40)}...`);
console.log(`  full token length: ${wafCookie?.value?.length}`);

console.log("\n=== STEP 3a: Retry via engineFetch (our path) ===");
const retry1 = await engineFetch("https://www.booking.com/", {
  profile,
  cookieJar,
  referrer: "",
  timeout: 30_000,
  proxy: null,
  proxyBridgeUrl: null,
  method: "GET",
  destination: "document",
  redirect: "manual",
  userActivation: true,
});
const r1html = await retry1.response.text();
console.log(`  status=${retry1.response.status} bytes=${r1html.length} final=${retry1.finalUrl}`);

console.log("\n=== STEP 3b: Retry with chal_t param ===");
const url2 = `https://www.booking.com/?chal_t=${Date.now()}&force_referer=`;
const retry2 = await engineFetch(url2, {
  profile,
  cookieJar,
  referrer: "https://www.booking.com/",
  timeout: 30_000,
  proxy: null,
  proxyBridgeUrl: null,
  method: "GET",
  destination: "document",
  redirect: "manual",
  userActivation: true,
});
const r2html = await retry2.response.text();
console.log(`  status=${retry2.response.status} bytes=${r2html.length} final=${retry2.finalUrl}`);

console.log("\n=== STEP 4: Test token via Node native fetch ===");
const cookieHeader = `aws-waf-token=${wafCookie?.value}`;
try {
  const r = await fetch("https://www.booking.com/", {
    headers: {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
      "Cookie": cookieHeader,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
      "Accept-Language": "en-US,en;q=0.9",
    },
    redirect: "manual",
  });
  console.log(`  status=${r.status} content-length=${r.headers.get("content-length")}`);
  const body = await r.text();
  console.log(`  body bytes=${body.length}`);
  console.log(`  has challenge.js: ${body.includes("challenge.js")}`);
  console.log(`  title: ${(body.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "").slice(0, 80)}`);
} catch (e: any) {
  console.log(`  fetch error: ${e?.message}`);
}
