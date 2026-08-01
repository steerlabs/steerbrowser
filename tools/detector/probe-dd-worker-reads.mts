/**
 * Phase 2 probe — Round D2.
 *
 * Captures every property the DataDome v1.29.2 worker SDK touches on
 * the worker-realm `WorkerNavigator` (and on `navigator.userAgentData`
 * as a sub-read). Requires `STEER_DEBUG_WORKER_READS=1` — gate is in
 * `src/renderer/engine.ts` `workerReadDebugState`.
 *
 * Output is the ground-truth read list referenced by
 * `docs/detector-worker-reads.md`. Values are clipped to 200 chars so
 * they're readable; full details in the log's raw JSON.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { selectProfile, getProfileById } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../../src/browser/fetch.js';
import { PageRuntime, getWorkerReadLog, resetWorkerReadLog, getWorkerDebugLog, resetWorkerDebugLog } from '../../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../../src/network/interceptor.js';

const OUT_DIR = resolvePath('/tmp/dd-workers');
mkdirSync(OUT_DIR, { recursive: true });

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);

const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
const jar = new CookieJar();

const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
const config = extractDataDomeConfig(html);
if (!config) { console.error('no config'); process.exit(1); }

const liveCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(liveCookie || (config as any).cookie || '')}&referer=${encodeURIComponent(target)}&s=${(config as any).s ?? ''}${(config as any).e ? `&e=${(config as any).e}` : ''}&b=${(config as any).b ?? ''}&dm=cd`;

const res = await fetchSubResource(url, target, 'xhr', profile, jar);
const interstitialHtml = await res.text();

resetWorkerReadLog();
resetWorkerDebugLog();
resetXhrDebugLog();

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: interstitialHtml,
    url,
    profile,
    cookieJar: jar,
    timeout: 35000,
    captureNetwork: true,
  });
} catch (e: any) {
  console.error('load err:', e?.message);
}

// The DD worker runs asynchronously. Multiple render cycles flush the
// microtask/macrotask queue so the worker has time to execute every
// navigator read before we snapshot the log.
for (let i = 0; i < 4; i++) {
  try {
    await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true } as any);
  } catch (e: any) {
    console.error(`render[${i}] err:`, e?.message);
    break;
  }
}
// Also give the worker event loop a tick in case reads are still pending.
await new Promise((r) => setTimeout(r, 500));

const log = getWorkerReadLog();
console.log(`[1] worker-read log entries: ${log.entries.length} (enabled=${log.enabled})`);

// Group by (target, prop) with count + first value.
const groups = new Map<string, { count: number; values: Set<string>; firstT: number }>();
for (const entry of log.entries) {
  const k = `${entry.target}.${entry.prop}`;
  const g = groups.get(k) ?? { count: 0, values: new Set<string>(), firstT: entry.t };
  g.count += 1;
  g.values.add(entry.value);
  groups.set(k, g);
}

console.log(`[2] unique (target, prop) keys: ${groups.size}\n`);
const sorted = [...groups.entries()].sort((a, b) => b[1].count - a[1].count);
for (const [key, g] of sorted) {
  const vals = [...g.values].slice(0, 3).join(' | ');
  console.log(`    ${g.count.toString().padStart(3)} × ${key}  →  ${vals}`);
}

writeFileSync(`${OUT_DIR}/reads.json`, JSON.stringify(log.entries, null, 2), 'utf8');
console.log(`\n[3] raw log written to ${OUT_DIR}/reads.json (${log.entries.length} entries)`);

// Pull the worker debug log to see what the worker POSTed back to the
// page. `STEER_DEBUG_WORKER_SRC=1` enables source+message capture.
const dbg = getWorkerDebugLog();
const postEntries = dbg.entries.filter((e) => e.event === 'workerPostMessage');
console.log(`\n[3b] worker postMessage entries: ${postEntries.length}`);
for (const e of postEntries) {
  console.log(`    dir=${e.direction}  type=${e.dataType}  preview=${e.preview}`);
}

const dlog = getXhrDebugLog();
for (const d of dlog) {
  if (!d.responseBody) continue;
  const m = /ir=([^&"]+)/.exec(d.responseBody);
  if (m) {
    const codes = decodeURIComponent(m[1]);
    console.log(`\n[4] ir (from response): ${codes.split(',').length} codes — ${codes}`);
  }
}

await runtime.close();
process.exit(0);
