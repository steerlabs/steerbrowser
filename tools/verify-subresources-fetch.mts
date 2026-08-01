/**
 * Show the subresources PageRuntime now fetches for /sf — images,
 * fonts, icons, preloads. Anti-bot server logs check these exist.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();

const rt = new PageRuntime();
const loadResult = await rt.load({
  html, url: "https://www.yelp.com/sf", profile, cookieJar: jar,
  timeout: 30_000, captureNetwork: true,
});
await rt.close();

const entries = (loadResult as any).networkLog?.entries ?? [];
const byType: Record<string, number> = {};
const byHost: Record<string, number> = {};
for (const e of entries) {
  byType[e.resourceType] = (byType[e.resourceType] ?? 0) + 1;
  try {
    const host = new URL(e.url).hostname;
    byHost[host] = (byHost[host] ?? 0) + 1;
  } catch {}
}
console.log(`total entries: ${entries.length}`);
console.log("by resource type:");
for (const [t, n] of Object.entries(byType).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${t}: ${n}`);
}
console.log("\ntop 10 hosts:");
const hosts = Object.entries(byHost).sort((a, b) => b[1] - a[1]).slice(0, 10);
for (const [h, n] of hosts) console.log(`  ${h}: ${n}`);

// Show first 5 of each type
console.log("\nsample entries:");
const byTypeSamples: Record<string, any[]> = {};
for (const e of entries) {
  (byTypeSamples[e.resourceType] ??= []).push(e);
}
for (const [t, samples] of Object.entries(byTypeSamples)) {
  console.log(`  [${t}]`);
  for (const e of samples.slice(0, 3)) {
    console.log(`    ${e.status} ${e.url.slice(0, 120)}`);
  }
}
process.exit(0);
