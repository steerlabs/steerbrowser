/**
 * Probe Yelp /search via the pinned fingerprint-chromium binary.
 * Goal: confirm /search is reachable on this IP via a "real" Chrome.
 * Once confirmed, we have a target to chase with our in-process stack.
 */
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";

console.log("Step 1: /sf (warmup)...");
const t0 = Date.now();
try {
  const r1 = await chromiumFetch("https://www.yelp.com/sf", { timeout: 60000 });
  console.log(`  status=200ish bytes=${r1.html.length} title="${r1.title?.slice(0, 60)}" elapsed=${Date.now()-t0}ms`);

  console.log("\nStep 2: /search (with chromium-bridge cookies)...");
  const t1 = Date.now();
  const r2 = await chromiumFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    timeout: 60000,
    cookieJar: r1.cookieJar,
    referrer: "https://www.yelp.com/sf",
  });
  console.log(`  status=200ish bytes=${r2.html.length} title="${r2.title?.slice(0, 60)}" elapsed=${Date.now()-t1}ms`);
  const blocked = r2.html.includes("captcha-delivery") || r2.html.includes("Please enable JS") || r2.html.length < 5000;
  console.log(`  blocked=${blocked}`);
  const bizMatches = r2.html.match(/\/biz\/[a-z0-9-]+/g) || [];
  console.log(`  unique /biz/ links: ${new Set(bizMatches).size}`);
  if (bizMatches.length > 0) console.log(`  sample: ${[...new Set(bizMatches)].slice(0, 3).join(", ")}`);

  if (r2.cookieJar) {
    const cookies = r2.cookieJar.getCookies();
    const dd = cookies.find((c: any) => c.name === "datadome");
    if (dd) console.log(`  datadome cookie: ${dd.value.slice(0, 50)}...`);
  }
} catch (e: any) {
  console.log(`ERR ${e.message?.slice(0, 200)} elapsed=${Date.now()-t0}ms`);
}
process.exit(0);
