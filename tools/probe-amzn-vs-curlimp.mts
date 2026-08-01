/**
 * curl-impersonate Chrome 146 gets 200 on amazon.com/s?k=laptop. Our impit
 * gets 503. Find the wire-layer difference.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { tlsFetch } from '../src/browser/tls-fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();

console.log("=== Test 1: chromeFetch (full pipeline w/ challenge solver) ===");
{
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.amazon.com/s?k=laptop", {
    profile, cookieJar: jar, timeout: 60_000,
  });
  const body = await r.response.text();
  console.log(`status=${r.response.status} len=${body.length}`);
  console.log(`server=${r.response.headers.get("server")}`);
  console.log(`x-amz-rid=${r.response.headers.get("x-amz-rid")}`);
  console.log(`x-amz-id=${r.response.headers.get("x-amz-id")}`);
  console.log("snippet:", body.slice(0, 250));
}

console.log("\n=== Test 2: tlsFetch raw (no challenge solver) ===");
{
  const r = await tlsFetch("https://www.amazon.com/s?k=laptop", { redirect: "manual" });
  const body = await r.text();
  console.log(`status=${r.status} len=${body.length}`);
  for (const [k, v] of r.headers.entries()) {
    if (k.startsWith("x-") || k === "server" || k === "set-cookie") console.log(`  ${k}: ${v}`);
  }
  console.log("snippet:", body.slice(0, 250));
}

console.log("\n=== Test 3: tlsFetch with Cookie pre-populated from curl run ===");
// Capture cookies from curl-impersonate first
process.exit(0);
