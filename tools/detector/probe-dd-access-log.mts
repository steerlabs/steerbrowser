/**
 * Run the live DD v1.29.2 interstitial SDK under an access-logging
 * getter wrap over Navigator/Screen/Performance/Document prototypes.
 * Every get on these objects is recorded with the observed value
 * (clipped). Used to correlate which specific fingerprint reads map
 * to ir codes.
 *
 * STATUS (2026-04-17, end of Round D1):
 *   - Getter wrap works for SAME-SCRIPT reads: confirmed by seeding a
 *     `navigator.userAgent` read inside the instrument itself (shows
 *     up as 1 entry). Confirms the install path.
 *   - Getter wrap captures ZERO reads from the DD SDK. The SDK uses
 *     some path (suspected Web Worker + possibly
 *     `Object.create(navigator)` indirection) that does NOT traverse
 *     Navigator.prototype accessors in this realm.
 *   - Extending to capture worker-side reads requires instrumenting
 *     `createWorkerNavigator` in `src/renderer/engine.ts` before the
 *     worker script runs. Tracked as a D2 follow-up.
 */
import { selectProfile, getProfileById } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../../src/browser/fetch.js';
import { PageRuntime } from '../../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../../src/network/interceptor.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);
const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
const jar = new CookieJar();

const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
const config = extractDataDomeConfig(html);
if (!config) { console.error('no config'); process.exit(1); }
const live = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(live || (config as any).cookie || '')}&referer=${encodeURIComponent(target)}&s=${(config as any).s ?? ''}${(config as any).e ? `&e=${(config as any).e}` : ''}&b=${(config as any).b ?? ''}&dm=cd`;

const res = await fetchSubResource(url, target, 'xhr', profile, jar);
const interstitialHtml = await res.text();

// Inject an instrumentation bootstrap BEFORE the SDK inline script runs
// to install logging Proxies on navigator/screen/document. The logged
// reads are collected into window.__ddAccessLog.
const INSTRUMENT = `<script>try { globalThis.__instrumentRan = true; globalThis.__instrumentErr = null; } catch(e) { globalThis.__instrumentErr = String(e); }
try {
(function(){
  globalThis.__ddAccessLog = [];
  globalThis.__ddProtoAccessLog = [];
  function clip(v) {
    try {
      if (typeof v === 'function') return '[Function:' + (v.name || 'anon') + ']';
      if (v === null) return null;
      if (typeof v === 'object') return Object.prototype.toString.call(v);
      const s = String(v);
      return s.length > 120 ? s.slice(0, 120) + '…' : s;
    } catch (e) { return '[clip-err]'; }
  }
  // Instrument every getter on Navigator.prototype / Screen.prototype
  // / Document.prototype by wrapping in a logging getter that still
  // delegates to the original.
  function wrapProto(protoName, proto) {
    if (!proto) return;
    const names = Object.getOwnPropertyNames(proto);
    for (const name of names) {
      if (name === 'constructor') continue;
      const desc = Object.getOwnPropertyDescriptor(proto, name);
      if (!desc || !desc.configurable) continue;
      if (typeof desc.get === 'function') {
        const origGet = desc.get;
        desc.get = function () {
          let v;
          try { v = origGet.call(this); } catch (e) {
            globalThis.__ddProtoAccessLog.push({ target: protoName, prop: name, err: String(e && e.message || e), t: performance.now() });
            throw e;
          }
          try {
            globalThis.__ddProtoAccessLog.push({ target: protoName, prop: name, value: clip(v), t: performance.now() });
          } catch {}
          return v;
        };
        try { Object.defineProperty(proto, name, desc); } catch {}
      } else if (typeof desc.value === 'function') {
        const origFn = desc.value;
        const wrappedFn = function (...args) {
          try { globalThis.__ddProtoAccessLog.push({ target: protoName, prop: name + '()', args: args.map(clip), t: performance.now() }); } catch {}
          return origFn.apply(this, args);
        };
        try { Object.defineProperty(proto, name, { ...desc, value: wrappedFn }); } catch {}
      }
    }
  }
  try { wrapProto('Navigator', Object.getPrototypeOf(navigator)); } catch(e) { globalThis.__wrapNavErr = String(e); }
  // Immediate probe: trigger a read on navigator.userAgent to confirm the
  // getter wrap is live.
  try {
    const ua = navigator.userAgent;
    globalThis.__uaReadLen = String(ua).length;
  } catch(e) { globalThis.__uaReadErr = String(e); }
  try { wrapProto('Screen', Object.getPrototypeOf(screen)); } catch(e) {}
  try { wrapProto('Performance', Object.getPrototypeOf(performance)); } catch(e) {}
  // For document we only wrap specific props to avoid breaking DOM
  // traversal. visibilityState, hidden, hasFocus, readyState, cookie,
  // referrer, URL, domain are the common DD probes.
  try {
    const DocProto = Object.getPrototypeOf(document);
    const docProps = ['visibilityState','hidden','hasFocus','readyState','cookie','referrer','URL','domain','documentElement','body','compatMode','characterSet','contentType','location','title','currentScript','defaultView','forms','links','images'];
    for (const name of docProps) {
      const desc = Object.getOwnPropertyDescriptor(DocProto, name);
      if (!desc || !desc.configurable) continue;
      if (typeof desc.get === 'function') {
        const origGet = desc.get;
        desc.get = function () {
          const v = origGet.call(this);
          try { globalThis.__ddProtoAccessLog.push({ target: 'Document', prop: name, value: clip(v), t: performance.now() }); } catch {}
          return v;
        };
        try { Object.defineProperty(DocProto, name, desc); } catch {}
      }
    }
  } catch(e) {}
})();
} catch(e) { globalThis.__instrumentInnerErr = String(e && e.message || e); }
</script>`;

const instrumentedHtml = interstitialHtml.replace('<script>', INSTRUMENT + '<script>');
{
  const pos = instrumentedHtml.indexOf('__instrumentRan');
  console.log(`[diag] INSTRUMENT injected at offset ${pos} / html len ${instrumentedHtml.length}`);
}

resetXhrDebugLog();
const runtime = new PageRuntime();
try {
  await runtime.load({ html: instrumentedHtml, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });
} catch (e: any) { console.error('load err:', e?.message); }

// Run ONE render with the evaluation to pull the log BEFORE any further
// render cycle can reset realm state.
let accessLog: any[] = [];
try {
  const expression = 'return { instrumentRan: globalThis.__instrumentRan, instrumentErr: globalThis.__instrumentErr, innerErr: globalThis.__instrumentInnerErr, uaReadLen: globalThis.__uaReadLen, uaReadErr: globalThis.__uaReadErr, wrapNavErr: globalThis.__wrapNavErr, proto: globalThis.__ddProtoAccessLog || [], access: globalThis.__ddAccessLog || [] };';
  const result = (await runtime.render({
    scriptTimeout: 8000,
    captureNetwork: true,
    skipExtraction: true,
    evaluation: { expression, timeout: 5000 },
  } as any)) as any;
  const ev = result?.evaluationResult ?? {};
  accessLog = (ev.proto ?? []).concat(ev.access ?? []);
  console.log(`[diag] instrumentRan=${ev.instrumentRan} err=${ev.instrumentErr} innerErr=${ev.innerErr} uaRead=${ev.uaReadLen} uaErr=${ev.uaReadErr} wrapNav=${ev.wrapNavErr}; proto=${ev.proto?.length ?? 0} access=${ev.access?.length ?? 0}`);
} catch (e: any) { console.error('log fetch err:', e?.message); }

// Group by target+prop, count reads, dedupe values
const groups = new Map<string, { count: number; values: Set<string>; firstT: number }>();
for (const entry of accessLog) {
  const k = `${entry.target}.${entry.prop}`;
  const g = groups.get(k) ?? { count: 0, values: new Set<string>(), firstT: entry.t };
  g.count += 1;
  g.values.add(String(entry.value));
  groups.set(k, g);
}

console.log(`Total logged reads: ${accessLog.length}`);
console.log(`Unique (target, prop) keys: ${groups.size}\n`);
const sorted = [...groups.entries()].sort((a, b) => b[1].count - a[1].count);
for (const [key, g] of sorted) {
  const vals = [...g.values].slice(0, 3).join(' | ');
  console.log(`  ${g.count.toString().padStart(3)} × ${key}  →  ${vals}`);
}

// Also dump ir
const dlog = getXhrDebugLog();
for (const d of dlog) {
  if (!d.responseBody) continue;
  const m = /ir=([^&"]+)/.exec(d.responseBody);
  if (m) console.log(`\nir (from response): ${decodeURIComponent(m[1]).split(',').length} codes — ${decodeURIComponent(m[1])}`);
}

await runtime.close();
process.exit(0);
