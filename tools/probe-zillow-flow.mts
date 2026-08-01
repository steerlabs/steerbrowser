/**
 * End-to-end Zillow flow:
 *   1. Load zillow.com homepage
 *   2. Find search input + fill with "San Francisco, CA"
 *   3. Submit / navigate to search URL
 *   4. From results, find a listing link
 *   5. Click / navigate to that listing detail page
 *   6. Verify listing content (price, address, etc.)
 */
import { PageRuntime } from '../src/renderer/engine.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { chromeFetch } from '../src/browser/fetch.js';

async function evaluate<T>(runtime: PageRuntime, expression: string): Promise<T> {
  const r = await runtime.render({ scriptTimeout: 0, evaluation: { expression, timeout: 10_000 } });
  const v = r.evaluationResult as any;
  if (v && typeof v === "object" && "error" in v && v.error) throw new Error(v.error);
  return v as T;
}
async function findFirstSelector(runtime: PageRuntime, selectors: string[]): Promise<string | null> {
  return evaluate<string | null>(runtime, `
    for (const selector of ${JSON.stringify(selectors)}) {
      if (document.querySelector(selector)) return selector;
    }
    return null;
  `);
}

const profile = selectProfile(0); // win-chrome-146-nvidia-1080p — same as antibot-interaction test default
const cookieJar = new CookieJar();

console.log("=".repeat(70));
console.log("STEP 1: Load zillow.com homepage");
console.log("=".repeat(70));
const homeFetched = await chromeFetch("https://www.zillow.com/", {
  profile, cookieJar, timeout: 25_000,
});
const homeHtml = await homeFetched.response.text();
console.log(`Status: ${homeFetched.response.status}, body: ${homeHtml.length} bytes`);
console.log(`Title match: ${(homeHtml.match(/<title>([^<]+)<\/title>/) ?? [, "?"])[1]}`);

const homeRuntime = new PageRuntime();
await homeRuntime.load({
  html: homeHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ""), // strip scripts (faster)
  url: homeFetched.finalUrl,
  profile,
  cookieJar,
  timeout: 25_000,
});
const homeSnapshot = await homeRuntime.render({ scriptTimeout: 0 });
console.log(`Rendered title: "${homeSnapshot.title}", links=${homeSnapshot.links.length}, forms=${homeSnapshot.forms.length}`);

console.log("\n" + "=".repeat(70));
console.log("STEP 2: Find search input");
console.log("=".repeat(70));
const searchSelector = await findFirstSelector(homeRuntime, [
  'input[type="text"][placeholder*="address" i]',
  'input[type="text"][placeholder*="city" i]',
  'input[type="text"][placeholder*="zip" i]',
  'input[name="searchQuery"]',
  'input[name="q"]',
  'input[type="search"]',
  'input[type="text"]',
]);
console.log(`Search input selector: ${searchSelector ?? "(NOT FOUND)"}`);
if (searchSelector) {
  const placeholder = await evaluate<string | null>(homeRuntime, `
    const el = document.querySelector(${JSON.stringify(searchSelector)});
    return el ? (el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.id || el.name) : null;
  `);
  console.log(`  ↳ placeholder/aria/id/name: "${placeholder}"`);
}

console.log("\n" + "=".repeat(70));
console.log("STEP 3: Construct search results URL directly (Zillow uses URL-based search)");
console.log("=".repeat(70));
// Zillow search URL pattern: /homes/{location}_rb/
const searchUrl = "https://www.zillow.com/san-francisco-ca/";
console.log(`Target: ${searchUrl}`);

await homeRuntime.close();

const searchFetched = await chromeFetch(searchUrl, {
  profile, cookieJar, timeout: 25_000, referrer: "https://www.zillow.com/",
});
const searchHtml = await searchFetched.response.text();
console.log(`Status: ${searchFetched.response.status}, body: ${searchHtml.length} bytes`);
const challengeHits = (searchHtml.match(/captcha|Powered and protected|robot/i) ?? []).length;
console.log(`Challenge keywords found: ${challengeHits}`);

const searchRuntime = new PageRuntime();
await searchRuntime.load({
  html: searchHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ""),
  url: searchFetched.finalUrl,
  profile,
  cookieJar,
  timeout: 25_000,
});
const searchSnap = await searchRuntime.render({ scriptTimeout: 0 });
console.log(`Rendered title: "${searchSnap.title}"`);
console.log(`Links: ${searchSnap.links.length}, forms: ${searchSnap.forms.length}, interactables: ${searchSnap.interactables.length}`);

console.log("\n" + "=".repeat(70));
console.log("STEP 4: Find listing links (Zillow listings are /homedetails/...)");
console.log("=".repeat(70));
const listingHrefs = await evaluate<{ href: string; text: string }[]>(searchRuntime, `
  const links = Array.from(document.querySelectorAll('a[href*="/homedetails/"]'));
  return links.slice(0, 10).map(a => ({ href: a.href, text: (a.textContent ?? '').trim().slice(0, 100) }));
`);
console.log(`Listing links found: ${listingHrefs.length}`);
listingHrefs.slice(0, 5).forEach((l, i) => {
  console.log(`  [${i}] ${l.href}`);
  console.log(`       text: "${l.text}"`);
});

if (listingHrefs.length === 0) {
  console.log("\n[!] No /homedetails/ links found in static HTML — Zillow's results are likely client-rendered.");
  console.log("[!] Trying broader search for any listing-shaped link...");
  const anyHrefs = await evaluate<{ href: string; text: string }[]>(searchRuntime, `
    const links = Array.from(document.querySelectorAll('a[href]')).filter(a => /\\d{1,7}\\s+[A-Z]/i.test(a.textContent ?? ''));
    return links.slice(0, 10).map(a => ({ href: a.href, text: (a.textContent ?? '').trim().slice(0, 80) }));
  `);
  console.log(`Address-shaped links: ${anyHrefs.length}`);
  anyHrefs.slice(0, 5).forEach(l => console.log(`  ${l.href} — "${l.text}"`));
  // Also dump all link patterns
  const linkPatterns = await evaluate<Record<string, number>>(searchRuntime, `
    const counts = {};
    document.querySelectorAll('a[href]').forEach(a => {
      const m = a.getAttribute('href')?.match(/^(\\/[a-z-]+)/);
      const key = m ? m[1] : '(other)';
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  `);
  console.log("Link path patterns:");
  for (const [k, v] of Object.entries(linkPatterns).sort((a,b)=>(b[1]as number)-(a[1] as number)).slice(0, 15)) {
    console.log(`  ${k}: ${v}`);
  }

  // Look for next.js __NEXT_DATA__ or window state
  const stateBlobs = await evaluate<{ type: string; size: number; preview: string }[]>(searchRuntime, `
    const out = [];
    const nextData = document.getElementById('__NEXT_DATA__');
    if (nextData) out.push({ type: '__NEXT_DATA__', size: (nextData.textContent ?? '').length, preview: (nextData.textContent ?? '').slice(0, 200) });
    document.querySelectorAll('script[type="application/json"]').forEach(s => {
      const text = s.textContent ?? '';
      out.push({ type: s.id || 'application/json', size: text.length, preview: text.slice(0, 200) });
    });
    return out;
  `);
  console.log("State blobs:");
  stateBlobs.forEach(b => console.log(`  ${b.type}: ${b.size} bytes, preview: ${b.preview.slice(0, 80)}...`));
}

await searchRuntime.close();

if (listingHrefs.length > 0) {
  const listingUrl = listingHrefs[0].href;
  console.log("\n" + "=".repeat(70));
  console.log(`STEP 5: Visit listing detail: ${listingUrl}`);
  console.log("=".repeat(70));
  const listingFetched = await chromeFetch(listingUrl, {
    profile, cookieJar, timeout: 25_000, referrer: searchFetched.finalUrl,
  });
  const listingHtml = await listingFetched.response.text();
  console.log(`Status: ${listingFetched.response.status}, body: ${listingHtml.length} bytes`);
  const listingTitleMatch = (listingHtml.match(/<title>([^<]+)<\/title>/) ?? [, "?"])[1];
  console.log(`Title: "${listingTitleMatch}"`);

  const listingRuntime = new PageRuntime();
  await listingRuntime.load({
    html: listingHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ""),
    url: listingFetched.finalUrl,
    profile,
    cookieJar,
    timeout: 25_000,
  });
  await listingRuntime.render({ scriptTimeout: 0 });

  // Extract via raw HTML — listing page DOM is ~2MB, full querySelector traversal times out.
  // The structured data is in the static HTML anyway (Zillow renders SSR with React hydration).
  const titleEl = listingHtml.match(/<title>([^<]+)<\/title>/)?.[1] ?? "";
  const priceMatch = listingHtml.match(/\$[\d,]+(?:,\d{3})/g);
  const addressMatch = listingHtml.match(/"streetAddress"\s*:\s*"([^"]+)"/)?.[1]
    ?? listingHtml.match(/[A-Z][^,<>"]+,\s*[A-Z]{2}\s+\d{5}/)?.[0];
  const bedsMatch = listingHtml.match(/"bedrooms"\s*:\s*(\d+)/)?.[1]
    ?? listingHtml.match(/(\d+)\s*(?:bd|beds?|bedroom)/i)?.[1];
  const bathsMatch = listingHtml.match(/"bathrooms"\s*:\s*(\d+(?:\.\d+)?)/)?.[1];
  const sqftMatch = listingHtml.match(/"livingArea"\s*:\s*(\d+)/)?.[1];
  const yearMatch = listingHtml.match(/"yearBuilt"\s*:\s*(\d+)/)?.[1];
  const imgCount = (listingHtml.match(/<img\b/gi) ?? []).length;
  const mlsMatch = listingHtml.match(/MLS\s*#\s*([A-Z0-9-]+)/)?.[1];

  console.log("Listing details extracted from raw HTML:");
  console.log(`  Title:    "${titleEl}"`);
  console.log(`  Address:  "${addressMatch ?? '(none)'}"`);
  console.log(`  Price:    ${priceMatch ? priceMatch.slice(0, 3).join(", ") : "(none)"}`);
  console.log(`  Beds:     ${bedsMatch ?? "(none)"}`);
  console.log(`  Baths:    ${bathsMatch ?? "(none)"}`);
  console.log(`  Sqft:     ${sqftMatch ?? "(none)"}`);
  console.log(`  Year:     ${yearMatch ?? "(none)"}`);
  console.log(`  MLS#:     ${mlsMatch ?? "(none)"}`);
  console.log(`  Images:   ${imgCount}`);
  await listingRuntime.close();
}

console.log("\n=== FLOW COMPLETE ===");
process.exit(0);
