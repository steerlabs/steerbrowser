/**
 * Through the top-level BrowserSession API — the actual entry point
 * users hit — verify Yelp /sf → /search works with the regex fix,
 * no manual orchestration.
 */
import { BrowserSession } from '../src/index.js';

const session = new BrowserSession({ env: {} as any });

console.log("[1] session.navigate /sf");
const t0 = Date.now();
const sf = await session.navigate("https://www.yelp.com/sf");
console.log(`  elapsed: ${Date.now() - t0}ms`);
console.log(`  title: ${sf.title?.slice(0, 80)}`);
console.log(`  url: ${sf.currentUrl}`);

console.log("\n[2] session.navigate /search");
const t1 = Date.now();
const search = await session.navigate("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco");
console.log(`  elapsed: ${Date.now() - t1}ms`);
console.log(`  title: ${search.title?.slice(0, 80)}`);
console.log(`  url: ${search.currentUrl}`);
const html = (search as any).html ?? (search as any).rawHtml ?? "";
const bizCount = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  html len: ${html.length}  biz: ${bizCount}`);
process.exit(0);
