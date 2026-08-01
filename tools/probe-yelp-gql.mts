/**
 * Yelp's React frontend uses GraphQL. Find the GQL endpoint via /sf JS
 * bundles and try a search query through it.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// Find GQL endpoint mentions
const gqlPaths = new Set<string>();
for (const m of html.matchAll(/["'](\/(?:gql|graphql|api\/[a-z_]+)(?:\?[^"']*)?)['"]/gi)) {
  gqlPaths.add(m[1]!);
}
console.log("GQL/API paths in /sf HTML:");
for (const p of gqlPaths) console.log("  ", p);

// Try common GQL endpoints
for (const endpoint of ["/gql", "/gql/v3", "/gql/batch", "/graphql"]) {
  try {
    const r = await chromeFetch(`https://www.yelp.com${endpoint}`, {
      profile, cookieJar: jar, timeout: 30_000, referrer: "https://www.yelp.com/sf",
      method: "POST", body: JSON.stringify({ query: "{ __typename }" }),
      extraHeaders: { "Content-Type": "application/json", "X-Apollo-Operation-Type": "query" },
    });
    const t = await r.response.text();
    console.log(`${endpoint.padEnd(20)} → ${r.response.status} bytes=${t.length}`);
  } catch (e) {
    console.log(`${endpoint}: ${(e as Error).message.slice(0, 60)}`);
  }
}
process.exit(0);
