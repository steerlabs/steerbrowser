/**
 * Iteration 5 — coverage probe.
 *
 *   1. New categories: crypto/finance APIs, maps, OAuth flows, regional banks,
 *      flight tracking, dev infra, payment processors.
 *   2. chromium-bridge confirmation on iteration-4 failures (Tripadvisor,
 *      Hilton, DoorDash) to verify the unblock pattern holds.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // Crypto / market data APIs
  { url: "https://www.coinmarketcap.com/", group: "crypto-mkt" },
  { url: "https://www.coingecko.com/", group: "crypto-mkt" },
  { url: "https://crypto.com/", group: "crypto-mkt" },
  { url: "https://www.gemini.com/", group: "crypto-mkt" },
  { url: "https://www.blockchain.com/explorer", group: "crypto-mkt" },

  // Maps / location services
  { url: "https://www.google.com/maps", group: "maps" },
  { url: "https://www.bing.com/maps", group: "maps" },
  { url: "https://www.mapquest.com/", group: "maps" },
  { url: "https://www.openstreetmap.org/", group: "maps" },
  { url: "https://www.waze.com/", group: "maps" },

  // OAuth / SSO entry points (these often differ from the main domain)
  { url: "https://accounts.google.com/", group: "oauth" },
  { url: "https://github.com/login/oauth/authorize", group: "oauth" },
  { url: "https://login.microsoftonline.com/", group: "oauth" },
  { url: "https://appleid.apple.com/", group: "oauth" },

  // Regional / online banks
  { url: "https://www.capitalone.com/", group: "bank" },
  { url: "https://www.discover.com/", group: "bank" },
  { url: "https://www.usbank.com/", group: "bank" },
  { url: "https://www.ally.com/", group: "bank" },
  { url: "https://www.schwab.com/", group: "bank" },
  { url: "https://www.fidelity.com/", group: "bank" },

  // Flight tracking / aviation
  { url: "https://www.flightaware.com/", group: "flight" },
  { url: "https://www.flightradar24.com/", group: "flight" },
  { url: "https://www.skyscanner.com/", group: "flight" },
  { url: "https://www.kayak.com/flights", group: "flight" },

  // Payments / fintech
  { url: "https://stripe.com/", group: "payments" },
  { url: "https://www.paypal.com/", group: "payments" },
  { url: "https://venmo.com/", group: "payments" },
  { url: "https://squareup.com/", group: "payments" },
  { url: "https://wise.com/", group: "payments" },

  // Dev infra / cloud consoles
  { url: "https://aws.amazon.com/", group: "cloud" },
  { url: "https://cloud.google.com/", group: "cloud" },
  { url: "https://azure.microsoft.com/", group: "cloud" },
  { url: "https://www.digitalocean.com/", group: "cloud" },
  { url: "https://www.heroku.com/", group: "cloud" },

  // Music / podcasts (different from streaming video)
  { url: "https://soundcloud.com/", group: "music" },
  { url: "https://www.pandora.com/", group: "music" },
  { url: "https://www.deezer.com/", group: "music" },

  // Q&A / docs / reference
  { url: "https://en.wikipedia.org/wiki/Main_Page", group: "ref" },
  { url: "https://www.britannica.com/", group: "ref" },
  { url: "https://www.merriam-webster.com/", group: "ref" },

  // Misc heavy-bot suspects
  { url: "https://www.imdb.com/", group: "misc" },
  { url: "https://www.goodreads.com/", group: "misc" },
  { url: "https://www.pinterest.com/", group: "misc" },
];

const BRIDGE_RETRIES = [
  { url: "https://www.tripadvisor.com/", note: "iter4 DataDome 403" },
  { url: "https://www.hilton.com/", note: "iter4 Akamai 2.5KB" },
  { url: "https://www.doordash.com/", note: "iter4 CF 403" },
];

const profile = getDefaultProfile();

interface Result {
  url: string;
  group: string;
  status: number;
  ms: number;
  bodyBytes: number;
  challenge: string;
  title: string;
  textChars: number;
  links: number;
  pass: boolean;
  error?: string;
}

async function probeNative(site: { url: string; group: string }): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url: site.url, group: site.group,
    status: 0, ms: 0, bodyBytes: 0, challenge: "?", title: "",
    textChars: 0, links: 0, pass: false,
  };
  try {
    const jar = new CookieJar();
    const r = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 30_000 });
    result.status = r.response.status;
    result.ms = Date.now() - t0;
    const body = await r.response.text();
    result.bodyBytes = body.length;
    const title = extractTitle(body);
    result.title = title.slice(0, 50);
    const challenge = detectChallenge(r.response.status, body, title);
    result.challenge = challenge.type;
    const ext = parseAndExtract(body, r.response.url);
    result.textChars = ext.text.length;
    result.links = ext.links.length;
    result.pass = r.response.status >= 200 && r.response.status < 400 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000);
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

async function probeBridge(url: string): Promise<{ status: number; bytes: number; challenge: string; pass: boolean; ms: number; error?: string }> {
  const t0 = Date.now();
  try {
    const r = await chromiumFetch(url, { timeoutMs: 60_000, settleMs: 2000 });
    const title = extractTitle(r.html);
    const challenge = detectChallenge(r.response.status, r.html, title);
    const ext = parseAndExtract(r.html, r.finalUrl);
    return {
      status: r.response.status, bytes: r.html.length, challenge: challenge.type,
      pass: r.response.status >= 200 && r.response.status < 400 && challenge.type === "none"
        && (ext.text.length > 200 || r.html.length > 50_000),
      ms: Date.now() - t0,
    };
  } catch (err: any) {
    return { status: 0, bytes: 0, challenge: "err", pass: false, ms: Date.now() - t0, error: err?.message ?? String(err) };
  }
}

console.log(`Probing ${SITES.length} sites (iter5 categories)...\n`);
process.on("uncaughtException", (err) => console.error(`[uncaughtException]: ${err?.message ?? err}`));
process.on("unhandledRejection", (err: any) => console.error(`[unhandledRejection]: ${err?.message ?? err}`));

const results: Result[] = [];
for (const site of SITES) {
  let r: Result;
  try { r = await probeNative(site); } catch (err: any) {
    r = { url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
          challenge: "?", title: "", textChars: 0, links: 0, pass: false,
          error: err?.message ?? String(err) };
  }
  results.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.challenge !== "none" ? "🛡️ " : "⚠️ ";
  console.log(
    `${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.padEnd(50)} ` +
    `${r.bodyBytes.toString().padStart(7)}b ${r.ms.toString().padStart(4)}ms ` +
    `c=${r.challenge.padEnd(10)} t=${r.textChars.toString().padStart(5)} l=${r.links.toString().padStart(4)}` +
    (r.error ? ` err=${r.error.slice(0, 50)}` : ""),
  );
}

console.log("\n" + "=".repeat(80));
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
console.log("\nGROUP BREAKDOWN:");
for (const [group, rs] of byGroup) {
  const passed = rs.filter(r => r.pass).length;
  console.log(`  ${group.padEnd(11)}: ${passed}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
const totalChallenge = results.filter(r => !r.pass && !r.error && r.challenge !== "none").length;
const totalThin = results.filter(r => !r.pass && !r.error && r.challenge === "none").length;
const totalErr = results.filter(r => r.error).length;
console.log("\nTOTAL:");
console.log(`  ✅ Pass:       ${totalPass}/${results.length} (${Math.round(totalPass*100/results.length)}%)`);
console.log(`  🛡️  Challenge:  ${totalChallenge}/${results.length}`);
console.log(`  ⚠️  Thin:       ${totalThin}/${results.length}`);
console.log(`  💥 Error:      ${totalErr}/${results.length}`);

if (totalChallenge > 0 || totalThin > 0 || totalErr > 0) {
  console.log("\nFAILURES:");
  for (const r of results) {
    if (!r.pass) {
      console.log(`  ${r.group.padEnd(11)} ${r.url} → ${r.status}, c=${r.challenge}, body=${r.bodyBytes}b${r.error ? `, err=${r.error.slice(0,60)}` : ""}`);
    }
  }
}

console.log("\n" + "=".repeat(80));
console.log("\nCHROMIUM-BRIDGE RETRIES (iter4 failures):\n");
for (const site of BRIDGE_RETRIES) {
  const r = await probeBridge(site.url);
  const tag = r.pass ? "✅" : r.error ? "💥" : "🛡️ ";
  console.log(`${tag} [${r.status}] ${site.url.padEnd(40)} ${site.note.padEnd(22)} ${r.bytes.toString().padStart(7)}b ${r.ms.toString().padStart(5)}ms c=${r.challenge}${r.error ? ` err=${r.error.slice(0,60)}` : ""}`);
}
console.log("=".repeat(80));
