/**
 * Multi-site fingerprint probe. Runs chromeFetch + render against a curated
 * list of anti-bot-protected sites and reports per-site outcome. Skips the
 * puppeteer stealth fallback (which can hang) to give a clean read of
 * native chromeFetch + the wire/audio/canvas integration.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // DataDome family
  { url: "https://www.yelp.com/sf", group: "datadome", note: "/sf works (not IP-gated)" },
  { url: "https://www.yelp.com/nearme/pizza", group: "datadome", note: "/nearme works (not IP-gated)" },
  { url: "https://www.allocine.fr/", group: "datadome", note: "French DataDome site" },
  { url: "https://www.leboncoin.fr/", group: "datadome", note: "French DataDome classifieds" },

  // Akamai Bot Manager
  { url: "https://www.zillow.com/", group: "akamai", note: "Zillow homepage" },
  { url: "https://www.target.com/", group: "akamai", note: "Target homepage" },
  { url: "https://www.bestbuy.com/", group: "akamai", note: "Best Buy homepage" },

  // Cloudflare (Enterprise + own protection)
  { url: "https://www.cloudflare.com/", group: "cloudflare", note: "Cloudflare's own site" },
  { url: "https://discord.com/", group: "cloudflare", note: "Discord login" },
  { url: "https://www.shopify.com/", group: "cloudflare", note: "Shopify homepage" },

  // PerimeterX / HUMAN
  { url: "https://www.walmart.com/", group: "perimeterx", note: "Walmart homepage" },
  { url: "https://www.indeed.com/", group: "perimeterx", note: "Indeed jobs" },

  // E-commerce / heavy JS
  { url: "https://www.amazon.com/", group: "ecommerce", note: "Amazon homepage" },
  { url: "https://www.ebay.com/", group: "ecommerce", note: "eBay homepage" },
  { url: "https://www.etsy.com/", group: "ecommerce", note: "Etsy homepage" },

  // Heavy SPA / React / Next.js
  { url: "https://www.airbnb.com/", group: "spa", note: "Airbnb React" },
  { url: "https://www.notion.so/", group: "spa", note: "Notion landing" },
  { url: "https://vercel.com/", group: "spa", note: "Vercel Next.js" },

  // Social
  { url: "https://twitter.com/", group: "social", note: "X/Twitter" },
  { url: "https://www.instagram.com/", group: "social", note: "Instagram" },
  { url: "https://www.linkedin.com/", group: "social", note: "LinkedIn auth-gated" },

  // News
  { url: "https://www.nytimes.com/", group: "news", note: "NYT paywall" },
  { url: "https://www.bloomberg.com/", group: "news", note: "Bloomberg" },
  { url: "https://www.bbc.com/news", group: "news", note: "BBC News" },

  // Search
  { url: "https://www.google.com/", group: "search", note: "Google" },
  { url: "https://www.bing.com/", group: "search", note: "Bing" },
  { url: "https://duckduckgo.com/", group: "search", note: "DuckDuckGo" },

  // Media
  { url: "https://www.youtube.com/", group: "media", note: "YouTube" },
  { url: "https://www.netflix.com/", group: "media", note: "Netflix" },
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
    // Pass criteria: 200 + meaningful content + no challenge
    result.pass = r.response.status === 200 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000);
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log(`Probing ${SITES.length} sites...\n`);
const results: Result[] = [];
for (const site of SITES) {
  const r = await probe(site);
  results.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.challenge !== "none" ? "🛡️ " : "⚠️ ";
  console.log(
    `${tag} [${r.status}] ${site.group.padEnd(11)} ${site.url.padEnd(40)} ` +
    `${r.bodyBytes.toString().padStart(7)}b ${r.ms.toString().padStart(5)}ms ` +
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
console.log("=".repeat(80));
