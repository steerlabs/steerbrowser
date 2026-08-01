/**
 * Inspect why chromeFetch's challenge-retry still returns 202.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

console.log("=== STEP 1: First fetch ===");
const t1 = Date.now();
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
console.log(`  status=${first.response.status} bytes=${html1.length} elapsed=${Date.now() - t1}ms`);
console.log(`  cookies set: ${cookieJar.getCookies().map((c) => c.name).join(",")}`);

console.log("\n=== STEP 2: Render challenge ===");
const t2 = Date.now();
await renderPage({
  html: html1,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 15_000,
  captureNetwork: false,
});
console.log(`  elapsed=${Date.now() - t2}ms`);
console.log(`  cookies after render: ${cookieJar.getCookies().map((c) => `${c.name}=${c.value.slice(0, 20)}...`).join(", ")}`);
const wafToken = cookieJar.getCookies().find((c) => c.name === "aws-waf-token");
console.log(`  aws-waf-token set: ${!!wafToken}`);

console.log("\n=== STEP 3: Retry ===");
const t3 = Date.now();
const retry = await engineFetch("https://www.booking.com/", {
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
const html2 = await retry.response.text();
console.log(`  status=${retry.response.status} bytes=${html2.length} elapsed=${Date.now() - t3}ms`);
console.log(`  final=${retry.finalUrl}`);
console.log(`  title=${(html2.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "").slice(0, 100)}`);
console.log(`  has challenge.js: ${html2.includes("challenge.js")}`);
console.log(`  has AwsWafIntegration: ${html2.includes("AwsWafIntegration")}`);
console.log(`  cookies after retry: ${cookieJar.getCookies().map((c) => c.name).join(",")}`);

// Look at what cookies were sent in the retry
console.log("\n=== STEP 4: What cookies got sent? ===");
const cookieHeader = cookieJar.getCookieHeader("https://www.booking.com/", {
  initiatorUrl: "",
  method: "GET",
  isTopLevelNavigation: true,
});
console.log(`  cookie header: ${cookieHeader}`);
