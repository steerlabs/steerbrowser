/**
 * Drive the Amazon airpods → first product → reviews flow through
 * steerbrowser's tier ladder (chromeFetch + solveWithRetry for AWS WAF).
 * This mirrors the /browse handler logic without needing the wrangler
 * dev server (which can't load impit's native .node binary).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { solveWithRetry } from "../src/browser/challenge-solver.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const GENERIC_JS = new Set(["aws-waf", "cloudflare", "kasada", "akamai"]);
const profile = getDefaultProfile();
const jar = new CookieJar();

async function fetchWithSolver(url: string, referrer?: string): Promise<{ html: string; finalUrl: string; status: number }> {
  const r = await chromeFetch(url, { profile, cookieJar: jar, referrer, timeout: 15_000 });
  let html = await r.response.text();
  let status = r.response.status;
  let ch = detectChallenge(status, html, extractTitle(html));
  let finalUrl = r.finalUrl;
  if (GENERIC_JS.has(ch.type)) {
    const solved = await solveWithRetry(url, profile, jar, 1, { timeout: 30_000 });
    html = solved.html;
    status = solved.status;
    finalUrl = solved.finalUrl;
  }
  return { html, finalUrl, status };
}

console.log("Step 1: search amazon for 'airpods'");
const search = await fetchWithSolver("https://www.amazon.com/s?k=airpods");
console.log(`  → ${search.status} ${search.html.length}b at ${search.finalUrl}`);
console.log(`  title: ${extractTitle(search.html)}`);

const searchExt = parseAndExtract(search.html, search.finalUrl);
console.log(`  links=${searchExt.links.length} forms=${searchExt.forms.length} interactables=${searchExt.interactables.length}`);

// Find first product link. Amazon's SRP uses several patterns over time:
//   [data-component-type="s-search-result"] h2 a
//   div[data-asin] h2 a
//   a.a-link-normal[href*="/dp/"]
const productLinkRe = /href="(\/[^"]*\/dp\/[A-Z0-9]{8,12}[^"]*)"/i;
const productMatch = search.html.match(productLinkRe);
if (!productMatch) {
  console.log("  ✗ no /dp/ link found in SRP html");
  console.log(`  first 1500 chars: ${search.html.slice(0, 1500)}`);
  process.exit(1);
}
const productUrl = new URL(productMatch[1], search.finalUrl).href;
console.log(`  first product: ${productUrl}`);

console.log("\nStep 2: navigate to product page");
const product = await fetchWithSolver(productUrl, search.finalUrl);
console.log(`  → ${product.status} ${product.html.length}b at ${product.finalUrl}`);
console.log(`  title: ${extractTitle(product.html)}`);

console.log("\nStep 3: locate reviews section");
// Amazon product pages embed reviews in a "Customer reviews" section.
// Common markers / selectors:
//   #cm_cr-review_list, [data-hook="review"], #averageCustomerReviews
const reviewMarkers = [
  /#?cm_cr-review_list/,
  /data-hook="review"/,
  /id="averageCustomerReviews"/,
  /class="a-icon a-icon-star/,
  /<span[^>]*data-hook="rating-out-of-text"[^>]*>([^<]+)</,
  /<i[^>]*data-hook="average-star-rating"[^>]*>[\s\S]*?<span[^>]*>([^<]+)</,
];
for (const re of reviewMarkers) {
  const m = product.html.match(re);
  console.log(`  ${re}: ${m ? `MATCH${m[1] ? ` ("${m[1].trim().slice(0, 80)}")` : ""}` : "no"}`);
}

// Try to extract any visible review text snippet
const reviewBodyRe = /<span[^>]*data-hook="review-body"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/;
const rb = product.html.match(reviewBodyRe);
if (rb) {
  const text = rb[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  console.log(`\n  first review body snippet: "${text}"`);
}

// Also try the review link → all reviews page
const allReviewsLinkRe = /href="(\/[^"]*\/product-reviews\/[A-Z0-9]{8,12}[^"]*)"/i;
const arm = product.html.match(allReviewsLinkRe);
if (arm) {
  const reviewsUrl = new URL(arm[1], product.finalUrl).href;
  console.log(`\nStep 4: fetch full reviews page: ${reviewsUrl}`);
  const reviews = await fetchWithSolver(reviewsUrl, product.finalUrl);
  console.log(`  → ${reviews.status} ${reviews.html.length}b at ${reviews.finalUrl}`);
  console.log(`  title: ${extractTitle(reviews.html)}`);

  // Pull a few star ratings + bodies
  const starRe = /data-hook="review-star-rating"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/g;
  const bodyRe = /<span[^>]*data-hook="review-body"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/g;
  const stars: string[] = [];
  const bodies: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = starRe.exec(reviews.html)) && stars.length < 5) stars.push(m[1].trim());
  while ((m = bodyRe.exec(reviews.html)) && bodies.length < 5) {
    const t = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (t.length > 30) bodies.push(t.slice(0, 300));
  }
  console.log(`\n  stars (${stars.length}): ${JSON.stringify(stars)}`);
  console.log(`  bodies (${bodies.length}):`);
  for (const b of bodies) console.log(`    - ${b}`);
}
