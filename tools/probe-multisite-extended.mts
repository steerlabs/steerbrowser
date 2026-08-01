/**
 * Extended multi-site probe. Adds coverage for:
 *   - Anti-bot vendors NOT yet tested (Kasada, Imperva, F5 Shape, Arkose)
 *   - International sites (Korean, Japanese, German, Indian)
 *   - Known-hard sites we haven't tried (StockX, Glassdoor, StubHub)
 *   - Retries on the previously-blocked sites (Booking, Home Depot, Indeed)
 *
 * Same chromeFetch path as the first probe — no puppeteer fallback.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // Anti-bot vendors not yet tested
  { url: "https://www.canva.com/", group: "kasada", note: "Canva - Kasada-protected" },
  { url: "https://www.tiktok.com/", group: "kasada", note: "TikTok - rumored Kasada" },

  // Imperva Incapsula
  { url: "https://www.zendesk.com/", group: "imperva", note: "Zendesk" },
  { url: "https://www.okta.com/", group: "imperva", note: "Okta" },

  // F5 Shape Defense
  { url: "https://www.delta.com/", group: "f5shape", note: "Delta Airlines - F5 Shape" },
  { url: "https://www.united.com/", group: "f5shape", note: "United Airlines - F5 Shape" },
  { url: "https://www.bankofamerica.com/", group: "f5shape", note: "BoA - F5 Shape" },

  // Arkose Labs / FunCaptcha
  { url: "https://www.roblox.com/", group: "arkose", note: "Roblox - Arkose" },
  { url: "https://www.linkedin.com/login", group: "arkose", note: "LinkedIn login - has Arkose" },

  // Re-test previously-blocked
  { url: "https://www.booking.com/", group: "retry", note: "Booking - was AWS WAF block" },
  { url: "https://www.homedepot.com/", group: "retry", note: "Home Depot - was Akamai block" },
  { url: "https://www.indeed.com/", group: "retry", note: "Indeed - was Cloudflare block" },

  // Hard ticket / sneaker / resale sites
  { url: "https://stockx.com/", group: "resale", note: "StockX - PerimeterX" },
  { url: "https://www.stubhub.com/", group: "resale", note: "StubHub - DataDome" },
  { url: "https://www.glassdoor.com/", group: "resale", note: "Glassdoor - aggressive" },

  // Korean
  { url: "https://www.naver.com/", group: "korea", note: "Naver - Korea's Google" },
  { url: "https://www.coupang.com/", group: "korea", note: "Coupang" },
  { url: "https://www.daum.net/", group: "korea", note: "Daum / Kakao" },

  // Japanese
  { url: "https://www.yahoo.co.jp/", group: "japan", note: "Yahoo Japan" },
  { url: "https://www.rakuten.co.jp/", group: "japan", note: "Rakuten" },
  { url: "https://www.mercari.com/jp/", group: "japan", note: "Mercari Japan" },

  // Chinese
  { url: "https://www.baidu.com/", group: "china", note: "Baidu" },
  { url: "https://global.jd.com/", group: "china", note: "JD.com global" },
  { url: "https://www.aliexpress.us/", group: "china", note: "AliExpress US" },

  // German
  { url: "https://www.otto.de/", group: "europe", note: "Otto.de" },
  { url: "https://www.zalando.de/", group: "europe", note: "Zalando" },
  { url: "https://www.idealo.de/", group: "europe", note: "idealo" },

  // Indian
  { url: "https://www.flipkart.com/", group: "india", note: "Flipkart" },
  { url: "https://www.myntra.com/", group: "india", note: "Myntra" },
  { url: "https://www.bigbasket.com/", group: "india", note: "BigBasket" },

  // Australian / UK
  { url: "https://www.coles.com.au/", group: "anz-uk", note: "Coles AU" },
  { url: "https://www.tesco.com/", group: "anz-uk", note: "Tesco UK" },
  { url: "https://www.argos.co.uk/", group: "anz-uk", note: "Argos UK" },

  // Crypto / financial
  { url: "https://www.coinbase.com/", group: "crypto", note: "Coinbase" },
  { url: "https://www.binance.com/", group: "crypto", note: "Binance" },
  { url: "https://www.kraken.com/", group: "crypto", note: "Kraken" },

  // Heavy SPA / dashboard
  { url: "https://app.netlify.com/", group: "spa-app", note: "Netlify dashboard" },
  { url: "https://app.supabase.com/", group: "spa-app", note: "Supabase dashboard" },
  { url: "https://app.posthog.com/", group: "spa-app", note: "PostHog dashboard" },
];

const profile = getDefaultProfile();

interface Result {
  url: string;
  group: string;
  note: string;
  status: number;
  finalUrl: string;
  ms: number;
  bodyBytes: number;
  challenge: string;
  title: string;
  textChars: number;
  links: number;
  pass: boolean;
  error?: string;
}

async function probe(site: typeof SITES[number]): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url: site.url, group: site.group, note: site.note,
    status: 0, finalUrl: site.url, ms: 0, bodyBytes: 0,
    challenge: "?", title: "", textChars: 0, links: 0, pass: false,
  };
  try {
    const jar = new CookieJar();
    const r = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 30_000 });
    result.status = r.response.status;
    result.finalUrl = r.response.url;
    result.ms = Date.now() - t0;
    const body = await r.response.text();
    result.bodyBytes = body.length;
    const title = extractTitle(body);
    result.title = title.slice(0, 60);
    const challenge = detectChallenge(r.response.status, body, title);
    result.challenge = challenge.type;
    const ext = parseAndExtract(body, r.response.url);
    result.textChars = ext.text.length;
    result.links = ext.links.length;
    result.pass = r.response.status === 200 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000);
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log(`Probing ${SITES.length} sites (extended set)...\n`);
const results: Result[] = [];
for (const site of SITES) {
  const r = await probe(site);
  results.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.challenge !== "none" ? "🛡️ " : "⚠️ ";
  console.log(
    `${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.padEnd(40)} ` +
    `${r.bodyBytes.toString().padStart(8)}b ${r.ms.toString().padStart(5)}ms ` +
    `c=${r.challenge.padEnd(10)} t=${r.textChars.toString().padStart(6)} l=${r.links.toString().padStart(4)}` +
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
  console.log(`  ${group.padEnd(12)}: ${passed}/${rs.length} pass`);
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
  console.log("\nFAILURES (challenge / thin / error):");
  for (const r of results) {
    if (!r.pass) {
      console.log(`  ${r.group.padEnd(11)} ${r.url} → status=${r.status}, challenge=${r.challenge}, body=${r.bodyBytes}b${r.error ? `, err=${r.error.slice(0,60)}` : ""}`);
    }
  }
}
console.log("=".repeat(80));
