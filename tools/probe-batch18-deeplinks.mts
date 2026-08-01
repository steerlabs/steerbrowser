/**
 * Batch 18 — DEEP LINKS, not homepages. Real-product navigation
 * targets: article pages, product pages, video pages, search results.
 * These are what users actually want to fetch in production.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Article / blog pages
  { url: "https://www.bbc.com/news", group: "article" },
  { url: "https://www.theguardian.com/world", group: "article" },
  { url: "https://techcrunch.com/category/startups/", group: "article" },
  { url: "https://arstechnica.com/science/", group: "article" },
  { url: "https://en.wikipedia.org/wiki/HTTP", group: "article" },
  { url: "https://en.wikipedia.org/wiki/Cloudflare", group: "article" },
  { url: "https://en.wikipedia.org/wiki/JavaScript", group: "article" },

  // Product / catalog pages
  { url: "https://www.amazon.com/dp/B0DGHYDZQS", group: "product" },
  { url: "https://www.bestbuy.com/site/searchpage.jsp?st=laptop", group: "product" },
  { url: "https://www.target.com/c/electronics/-/N-5xtg6", group: "product" },
  { url: "https://www.etsy.com/c/jewelry?ref=catnav-1", group: "product" },
  { url: "https://www.walmart.com/cp/electronics/3944", group: "product" },

  // Search result pages (uncached)
  { url: "https://duckduckgo.com/?q=hello+world", group: "search-result" },
  { url: "https://www.bing.com/search?q=hello+world", group: "search-result" },

  // GitHub deep
  { url: "https://github.com/trending", group: "github-deep" },
  { url: "https://github.com/torvalds/linux", group: "github-deep" },
  { url: "https://github.com/rust-lang/rust/issues", group: "github-deep" },
  { url: "https://github.com/microsoft/TypeScript/pulls", group: "github-deep" },

  // Stack Overflow questions
  { url: "https://stackoverflow.com/questions/tagged/javascript", group: "qa" },
  { url: "https://stackoverflow.com/questions/784539/how-do-i-rename-a-local-git-branch", group: "qa" },

  // Reddit communities
  { url: "https://www.reddit.com/r/programming/", group: "reddit" },
  { url: "https://old.reddit.com/r/programming/", group: "reddit" },

  // Video pages (without playback, just metadata)
  { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", group: "video" },
  { url: "https://vimeo.com/76979871", group: "video" },

  // News articles
  { url: "https://www.npr.org/sections/news/", group: "news-deep" },
  { url: "https://www.reuters.com/world/", group: "news-deep" },

  // Documentation
  { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript", group: "docs" },
  { url: "https://nodejs.org/en/docs/", group: "docs" },
  { url: "https://reactjs.org/docs/getting-started.html", group: "docs" },
  { url: "https://docs.python.org/3/", group: "docs" },

  // Maps / dynamic
  { url: "https://www.openstreetmap.org/", group: "maps2" },
  { url: "https://www.google.com/maps/place/New+York,+NY", group: "maps2" },

  // Recipe
  { url: "https://www.allrecipes.com/recipe/14617/banana-banana-bread/", group: "recipe-deep" },
  { url: "https://www.foodnetwork.com/recipes/recipes-a-z", group: "recipe-deep" },

  // Tech blogs
  { url: "https://blog.cloudflare.com/", group: "techblog" },
  { url: "https://stripe.com/blog/", group: "techblog" },
  { url: "https://aws.amazon.com/blogs/", group: "techblog" },
];

interface Result {
  url: string; group: string; status: number; ms: number;
  bodyBytes: number; challenge: string; pass: boolean; error?: string;
  hops: number;
}

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  const r: Result = {
    url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
    challenge: "?", pass: false, hops: 0,
  };
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 25_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    r.hops = resp.redirectHops?.length ?? 0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const ch = detectChallenge(resp.response.status, body, "");
    r.challenge = ch.type;
    r.pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] h=${r.hops} ${r.group.padEnd(13)} ${site.url.slice(0, 55).padEnd(55)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(14)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\nTOTAL: ${totalPass}/${results.length} pass (${(totalPass / results.length * 100).toFixed(1)}%)`);

console.log("\n=== FAILURES BY CHALLENGE TYPE ===");
const byChallenge = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? "tls-error" : r.challenge;
  if (!byChallenge.has(key)) byChallenge.set(key, []);
  byChallenge.get(key)!.push(r);
}
for (const [c, rs] of byChallenge) {
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.slice(0, 50)).join(", ")}`);
}
