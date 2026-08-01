import fs from "node:fs";
import { stealthFetch } from "../src/fallbacks/browser/stealth-fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const result = await stealthFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  {
    profile: getDefaultProfile(),
    warmupUrl: "https://www.yelp.com/sf",
    timeoutMs: 60_000,
  },
);
if (!result) { console.log("stealth unavailable"); process.exit(1); }
console.log(`status=${result.status} len=${result.html.length} title="${result.title}"`);
console.log(`finalUrl: ${result.finalUrl}`);
fs.writeFileSync("/tmp/yelp-search-pizza-sf.html", result.html);

const namedBizs: Array<{ name: string; url: string }> = [];
const seen = new Set<string>();
for (const m of result.html.matchAll(/href="(\/biz\/[^"?#]+)"[^>]*>([^<]+)</g)) {
  const url = m[1]!;
  const name = m[2]!.trim();
  if (name.length > 2 && !name.match(/^\d+$/) && !seen.has(url)) {
    seen.add(url);
    namedBizs.push({ name, url });
  }
}
console.log(`\nNamed biz entries: ${namedBizs.length}`);
for (const b of namedBizs.slice(0, 20)) console.log(`  ${b.name.padEnd(44)} ${b.url}`);

const lds = [...result.html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([^<]+)</g)];
console.log(`\nJSON-LD blocks: ${lds.length}`);
for (const [i, m] of lds.slice(0, 3).entries()) {
  try {
    const json = JSON.parse(m[1]!);
    console.log(`  [${i}] ${json["@type"] ?? "?"}: ${String(json.name || "").slice(0, 80)}`);
    if (json.itemListElement) {
      for (const e of json.itemListElement.slice(0, 10)) {
        console.log(`    #${e.position} ${e.item?.name || e.name} — ${e.item?.url || e.url}`);
      }
    }
  } catch {}
}
process.exit(0);
