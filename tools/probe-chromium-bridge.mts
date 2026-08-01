/**
 * Compare native chromeFetch vs chromium-bridge transport on the
 * persistent-block sites, then test API endpoints.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const PERSISTENT_BLOCKS = [
  { url: "https://www.booking.com/", note: "AWS WAF" },
  { url: "https://www.binance.com/", note: "AWS WAF" },
  { url: "https://www.indeed.com/", note: "CF 403" },
  { url: "https://www.glassdoor.com/", note: "CF 403" },
  { url: "https://stackoverflow.com/", note: "CF 403" },
  { url: "https://www.homedepot.com/", note: "Akamai strict" },
  { url: "https://www.americanairlines.com/", note: "F5 Shape" },
  { url: "https://www.delta.com/", note: "F5 Shape" },
];

const API_ENDPOINTS = [
  { url: "https://api.github.com/", note: "GitHub API root" },
  { url: "https://api.github.com/repos/torvalds/linux", note: "GitHub repo metadata" },
  { url: "https://jsonplaceholder.typicode.com/posts/1", note: "JSONPlaceholder" },
  { url: "https://httpbin.org/get", note: "httpbin GET" },
  { url: "https://httpbin.org/headers", note: "httpbin headers echo" },
  { url: "https://httpbin.org/cookies", note: "httpbin cookies" },
  { url: "https://api.spacexdata.com/v4/launches/latest", note: "SpaceX API" },
  { url: "https://pokeapi.co/api/v2/pokemon/pikachu", note: "PokeAPI" },
  { url: "https://restcountries.com/v3.1/name/germany", note: "RestCountries" },
  { url: "https://api.openweathermap.org/data/2.5/weather?q=London", note: "OpenWeather (no key, expect 401)" },
];

const profile = getDefaultProfile();

interface Result {
  url: string;
  note: string;
  transport: "chromeFetch" | "chromium-bridge";
  status: number;
  ms: number;
  bodyBytes: number;
  challenge: string;
  pass: boolean;
  contentSnippet: string;
  error?: string;
}

async function probeNative(url: string, note: string): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url, note, transport: "chromeFetch",
    status: 0, ms: 0, bodyBytes: 0, challenge: "?", pass: false, contentSnippet: "",
  };
  try {
    const r = await chromeFetch(url, { profile, cookieJar: new CookieJar(), timeout: 30_000 });
    result.status = r.response.status;
    result.ms = Date.now() - t0;
    const body = await r.response.text();
    result.bodyBytes = body.length;
    const title = extractTitle(body);
    const challenge = detectChallenge(r.response.status, body, title);
    result.challenge = challenge.type;
    const ext = parseAndExtract(body, r.response.url);
    result.pass = r.response.status >= 200 && r.response.status < 400 &&
      challenge.type === "none" && (ext.text.length > 200 || body.length > 50_000 ||
      // For APIs, JSON body of any size with valid status counts as pass
      (body.length > 0 && body.length < 50_000 && (body.startsWith("{") || body.startsWith("["))));
    result.contentSnippet = body.slice(0, 80).replace(/\s+/g, " ");
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

async function probeBridge(url: string, note: string): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url, note, transport: "chromium-bridge",
    status: 0, ms: 0, bodyBytes: 0, challenge: "?", pass: false, contentSnippet: "",
  };
  try {
    const r = await chromiumFetch(url, { timeoutMs: 60_000, settleMs: 2000 });
    result.status = r.response.status;
    result.ms = Date.now() - t0;
    result.bodyBytes = r.html.length;
    const title = extractTitle(r.html);
    const challenge = detectChallenge(r.response.status, r.html, title);
    result.challenge = challenge.type;
    const ext = parseAndExtract(r.html, r.finalUrl);
    result.pass = r.response.status >= 200 && r.response.status < 400 &&
      challenge.type === "none" && (ext.text.length > 200 || r.html.length > 50_000);
    result.contentSnippet = r.html.slice(0, 80).replace(/\s+/g, " ");
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log("\n=== API ENDPOINTS via native chromeFetch ===\n");
for (const api of API_ENDPOINTS) {
  const r = await probeNative(api.url, api.note);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.status >= 400 ? "❌" : "⚠️ ";
  console.log(`${tag} [${r.status}] ${api.url.padEnd(60)} ${r.bodyBytes.toString().padStart(7)}b ${r.ms.toString().padStart(4)}ms ${r.contentSnippet.slice(0, 60)}`);
}

console.log("\n=== PERSISTENT BLOCKS — native chromeFetch ===\n");
const nativeBlocks: Result[] = [];
for (const site of PERSISTENT_BLOCKS) {
  const r = await probeNative(site.url, site.note);
  nativeBlocks.push(r);
  const tag = r.pass ? "✅" : "🛡️ ";
  console.log(`${tag} [${r.status}] ${site.url.padEnd(40)} ${site.note.padEnd(15)} ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge}`);
}

console.log("\n=== PERSISTENT BLOCKS — chromium-bridge transport ===\n");
const bridgeResults: Result[] = [];
// Only test the ones that failed natively to save time
for (const site of PERSISTENT_BLOCKS) {
  const native = nativeBlocks.find(r => r.url === site.url);
  if (native?.pass) {
    console.log(`✅ [skip] ${site.url} — already passes natively`);
    continue;
  }
  const r = await probeBridge(site.url, site.note);
  bridgeResults.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.status >= 400 ? "❌" : "🛡️ ";
  console.log(`${tag} [${r.status}] ${site.url.padEnd(40)} ${site.note.padEnd(15)} ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge}${r.error ? ` err=${r.error.slice(0,60)}` : ""}`);
}

console.log("\n=== SUMMARY ===");
const bridgeWon = bridgeResults.filter(r => r.pass).length;
const bridgeFailed = bridgeResults.filter(r => !r.pass).length;
console.log(`chromium-bridge unblocked: ${bridgeWon}/${bridgeResults.length}`);
if (bridgeWon > 0) {
  console.log("\nSites unblocked by chromium-bridge:");
  for (const r of bridgeResults.filter(r => r.pass)) {
    console.log(`  ✅ ${r.url} — status=${r.status}, body=${r.bodyBytes}b`);
  }
}
if (bridgeFailed > 0) {
  console.log("\nSites STILL blocked even via chromium-bridge:");
  for (const r of bridgeResults.filter(r => !r.pass)) {
    console.log(`  🛡️  ${r.url} — status=${r.status}, c=${r.challenge}, body=${r.bodyBytes}b`);
  }
}
