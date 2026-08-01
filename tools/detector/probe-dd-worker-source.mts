/**
 * Phase 1 probe — Round D2.
 *
 * Tests the hypothesis that the live DataDome v1.29.2 interstitial SDK
 * collects its fingerprint from a Web Worker (not the page realm). The
 * D1 access-log probe (`probe-dd-access-log.mts`) proved the SDK does
 * NOT traverse Navigator.prototype in the page realm, so the collector
 * is somewhere else.
 *
 * Method:
 *   - Turn on `STEER_DEBUG_WORKER_SRC` so `recordWorkerDebug` captures
 *     every `new Worker(...)` call along with the resolved source code
 *     of the worker script.
 *   - Run the same fetch/load flow as `tools/test-dd-trace.mts`.
 *   - Dump every captured worker source to `/tmp/dd-workers/worker-NN.js`
 *     and print a summary (URL pattern, byte count, fingerprint-keyword
 *     counts for `canvas`, `audio`, `navigator.userAgent`,
 *     `performance.now`, `WebGL`, `OffscreenCanvas`).
 *
 * Output tells us:
 *   - If 0 workers → worker hypothesis refuted; move to Phase 1.4
 *     (Function/eval/iframe).
 *   - If workers exist → dump source, inspect for fingerprint code,
 *     then in Phase 2 instrument `createWorkerNavigator`.
 */
process.env.STEER_DEBUG_WORKER_SRC = "1";

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { selectProfile, getProfileById } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../../src/browser/fetch.js';
import { PageRuntime, getWorkerDebugLog, resetWorkerDebugLog } from '../../src/renderer/engine.js';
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
console.log(`[1] interstitial fetched: ${interstitialHtml.length} bytes`);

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

// Render once to let DD's boot sequence run. Multiple renders are fine
// for the worker log — entries accumulate.
try {
  await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true } as any);
} catch (e: any) {
  console.error('render err:', e?.message);
}

const dbg = getWorkerDebugLog();
console.log(`[2] worker debug entries: ${dbg.entries.length} (enabled=${dbg.enabled})`);

// Tally entries by event type.
const byEvent = new Map<string, number>();
for (const entry of dbg.entries) {
  const key = String(entry.event);
  byEvent.set(key, (byEvent.get(key) ?? 0) + 1);
}
for (const [k, v] of [...byEvent.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`    ${v.toString().padStart(3)} × ${k}`);
}

// Extract every worker construct URL and every resolved source.
const constructs = dbg.entries.filter(e => e.event === 'workerConstruct');
const sources = dbg.entries.filter(e => e.event === 'workerInitializeSource');
console.log(`\n[3] workerConstruct calls: ${constructs.length}`);
for (const c of constructs) {
  const u = String(c.resource ?? '');
  const previewUrl = u.length > 120 ? u.slice(0, 120) + '…' : u;
  console.log(`      name=${JSON.stringify(c.name ?? '')} resource=${previewUrl}`);
}

console.log(`\n[4] workerInitializeSource (with resolved code): ${sources.length}`);
const FP_KEYWORDS = [
  'canvas', 'getImageData', 'toDataURL', 'OffscreenCanvas',
  'webgl', 'getParameter',
  'AudioContext', 'OfflineAudioContext',
  'navigator.userAgent', 'navigator.platform', 'navigator.language',
  'performance.now', 'Date.now',
  'crypto.subtle', 'digest',
  'screen.width', 'screen.height',
  'postMessage',
  'WebAssembly',
];

for (let i = 0; i < sources.length; i++) {
  const s = sources[i]!;
  const code = String(s.codePreview ?? '');
  const fname = `worker-${String(i).padStart(2, '0')}.js`;
  writeFileSync(`${OUT_DIR}/${fname}`, code, 'utf8');
  const hits = FP_KEYWORDS.filter(k => code.includes(k));
  const urlPrev = String(s.resolvedUrl ?? '').slice(0, 120);
  console.log(`    [${i}] ${fname}  bytes=${code.length}  url=${urlPrev}`);
  console.log(`         keyword hits: ${hits.length === 0 ? '(none)' : hits.join(', ')}`);
}

// Also dump the ir from the interstitial response to confirm the oracle
// stayed consistent with what the probe saw.
const dlog = getXhrDebugLog();
for (const d of dlog) {
  if (!d.responseBody) continue;
  const m = /ir=([^&"]+)/.exec(d.responseBody);
  if (m) {
    const codes = decodeURIComponent(m[1]);
    console.log(`\n[5] ir (from response): ${codes.split(',').length} codes — ${codes}`);
  }
}

await runtime.close();
process.exit(0);
