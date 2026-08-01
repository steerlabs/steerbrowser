/**
 * Test perf.now() precision / rAF cadence / Date vs perf.now() drift
 * via an inline <script> in the page (where the DD SDK would run).
 */
import { renderPage } from '../../src/renderer/engine.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { getProfileById, getDefaultProfile } from '../../src/fingerprint/profiles.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? getDefaultProfile();

const html = `<!doctype html><html><head></head><body>
<script>
(async () => {
  const result = { probe: "timing-raf" };
  // 1. performance.now() precision
  const now1 = performance.now();
  const now2 = performance.now();
  const now3 = performance.now();
  result.nowSamples = [now1, now2, now3];
  result.nowDeltas = [now2 - now1, now3 - now2];

  // 2. Date vs performance.now() drift
  result.dateNow = Date.now();
  result.perfNow = performance.now();
  result.timeOrigin = performance.timeOrigin;

  // 3. performance.now() precision over 100 samples (smallest nonzero delta)
  const samples = [];
  for (let i = 0; i < 1000; i++) samples.push(performance.now());
  const deltas = [];
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i] - samples[i-1];
    if (d > 0) deltas.push(d);
  }
  deltas.sort((a,b) => a-b);
  result.minDelta = deltas[0];
  result.p50Delta = deltas[Math.floor(deltas.length/2)];
  result.maxDelta = deltas[deltas.length-1];

  // 4. rAF cadence - fire 5 rAFs and record timestamps
  result.rafRaw = [];
  result.rafRel = [];
  result.rafNowDelta = [];
  const rafStart = performance.now();
  result.rafStart = rafStart;
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      requestAnimationFrame((ts) => {
        const n = performance.now();
        result.rafRaw.push(ts);
        result.rafRel.push(ts - rafStart);
        result.rafNowDelta.push(ts - n);
        resolve();
      });
    });
  }

  // 5. Intl info
  try {
    const opts = Intl.DateTimeFormat().resolvedOptions();
    result.intl = { timeZone: opts.timeZone, locale: opts.locale, calendar: opts.calendar, numberingSystem: opts.numberingSystem };
    result.tzOffset = new Date().getTimezoneOffset();
  } catch (e) { result.intlErr = String(e); }

  // 6. performance entries
  try {
    result.navEntry = performance.getEntriesByType ? performance.getEntriesByType("navigation").map(e => ({
      name: e.name, entryType: e.entryType, type: e.type,
      startTime: e.startTime, duration: e.duration,
      responseStart: e.responseStart, responseEnd: e.responseEnd,
      domComplete: e.domComplete, loadEventEnd: e.loadEventEnd,
    })) : null;
  } catch (e) { result.navErr = String(e); }

  // 7. toFixed behavior on a perf.now() sample — DD decoded "toFixed" as a check target
  const n = performance.now();
  result.nowToFixed = n.toFixed(0);
  result.nowToFixed1 = n.toFixed(1);
  result.nowToFixed3 = n.toFixed(3);

  window.__probeResult = result;
})();
</script>
</body></html>`;

const result = await renderPage({
  html,
  url: 'https://example.com/probe.html',
  profile,
  cookieJar: new CookieJar(),
  timeout: 30_000,
  scriptTimeout: 30_000,
  evaluation: { expression: 'await new Promise(r => setTimeout(r, 500)); return window.__probeResult;', timeout: 10000 },
});
console.log(JSON.stringify(result.evaluationResult, null, 2));
process.exit(0);
