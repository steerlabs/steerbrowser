// Focused steer vs Lightpanda head-to-head analysis over a run.json produced
// by run.mjs. Complements report.mjs (which aggregates all engines) with the
// deltas that matter for the two lean engines:
//   - raw end-to-end agent-workflow latency (settles are not subtracted:
//     Steer /browse also performs an adaptive hydration settle)
//   - per-task matched-DOM and human-visible-coverage deltas
//   - failure/challenge catalogs per engine
//
// Usage: node compare-lp.mjs [--in results/run-lightpanda.json]

import { readFileSync } from "node:fs";
import { median, round } from "./metrics.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const IN = arg("in", "results/run-lightpanda.json");
const data = JSON.parse(readFileSync(new URL(IN, import.meta.url), "utf8"));
const MATCHED = data.meta.scoredSurface === "outerHTML converted to text for every engine";

const rows = data.results;
const get = (r, e) => r.engines[e];

function stats(engine) {
  const recs = rows.map((r) => get(r, engine)).filter(Boolean);
  const okRecs = recs.filter((r) => r.ok);
  const measured = (values) => {
    const value = median(values);
    return value === null ? null : round(value, 0);
  };
  const success = mean(recs.map((r) => Number.isFinite(r.successRate) ? r.successRate : (r.ok ? 1 : 0)));
  return {
    n: recs.length,
    medLat: measured(recs.map((r) => r.latencyMsMedian)),
    medLatOk: measured(okRecs.map((r) => r.latencyMsMedian)),
    p90Lat: (() => {
      const value = quantile(recs.map((r) => r.latencyMsMedian), 0.9);
      return value === null ? null : round(value, 0);
    })(),
    medRss: round(median(recs.map((r) => r.peakRssMb)), 0),
    maxRss: round(Math.max(...recs.map((r) => r.peakRssMb)), 0),
    medCpu: round(median(recs.map((r) => r.cpuSec)), 3),
    matchedDomRecall: MATCHED ? round(mean(recs.map((r) => r.accuracy?.recall).filter(Number.isFinite)), 3) : null,
    humanVisibleCoverage: round(mean(recs.map((r) => MATCHED ? r.humanVisibleCoverage?.recall : r.accuracy?.recall).filter(Number.isFinite)), 3),
    meanJaccard: round(mean(recs.map((r) => r.accuracy?.jaccard).filter(Number.isFinite)), 3),
    factRecall: round(mean(recs.map((r) => r.factRecall).filter((x) => x !== null && x !== undefined)), 3),
    success: round(success, 3),
  };
}

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
function quantile(xs, q) {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.floor(q * a.length))];
}

console.log("== overall stats (raw end-to-end workflow latency) ==");
for (const e of data.meta.engines) console.log(e.padEnd(11), JSON.stringify(stats(e)));
console.log("Readiness note: all browser clients request the fixed settle; Steer /browse also performs adaptive hydration settling, so no settle-adjusted engine-core latency is claimed.");

function printDeltas(title, field) {
  console.log(`\n== per-task ${title}: steer vs lightpanda (delta > 0.05) ==`);
  const deltas = [];
  for (const r of rows) {
    const s = field(get(r, "steer"));
    const l = field(get(r, "lightpanda"));
    if (!Number.isFinite(s) || !Number.isFinite(l)) continue;
    deltas.push({ id: r.id, cat: r.category, steer: s, lightpanda: l, delta: round(s - l, 3) });
  }
  deltas.sort((a, b) => b.delta - a.delta);
  for (const d of deltas) {
    if (Math.abs(d.delta) > 0.05) console.log(`${d.delta > 0 ? "steer++ " : "panda++"} ${String(d.delta).padStart(7)}  ${d.id} (${d.cat})  steer=${d.steer} lp=${d.lightpanda}`);
  }
  const sWins = deltas.filter((d) => d.delta > 0.05).length;
  const lWins = deltas.filter((d) => d.delta < -0.05).length;
  console.log(`ties(±0.05): ${deltas.length - sWins - lWins}, steer wins: ${sWins}, lightpanda wins: ${lWins}`);
}

if (MATCHED) printDeltas("matched DOM recall", (record) => record?.accuracy?.recall);
printDeltas("human-visible token coverage", (record) => MATCHED ? record?.humanVisibleCoverage?.recall : record?.accuracy?.recall);

console.log("\n== failures / challenges per engine ==");
for (const e of data.meta.engines) {
  const bad = rows.filter((r) => {
    const value = get(r, e);
    return value && (Number.isFinite(value.successRate) ? value.successRate < 1 : !value.ok);
  });
  console.log(`${e}: ${bad.length} failures`);
  for (const r of bad) {
    const x = get(r, e);
    console.log(`   ${r.id} (${r.category}) status=${x.status} challenge=${x.challenge ?? "-"} err=${(x.error || "").slice(0, 90)}`);
  }
}

console.log("\n== coverage by category (steer / lightpanda / get) ==");
const cats = [...new Set(rows.map((r) => r.category))].sort();
for (const c of cats) {
  const sub = rows.filter((r) => r.category === c);
  const dom = (e) => MATCHED ? round(mean(sub.map((r) => get(r, e)?.accuracy?.recall).filter(Number.isFinite)), 3) : null;
  const visible = (e) => round(mean(sub.map((r) => MATCHED ? get(r, e)?.humanVisibleCoverage?.recall : get(r, e)?.accuracy?.recall).filter(Number.isFinite)), 3);
  const lat = (e, adj = 0) => round(median(sub.map((r) => get(r, e)?.latencyMsMedian).filter(Number.isFinite)) - adj, 0);
  console.log(`${c.padEnd(11)} n=${String(sub.length).padStart(2)}  DOM s=${dom("steer")} lp=${dom("lightpanda")} get=${dom("get")}  visible s=${visible("steer")} lp=${visible("lightpanda")} get=${visible("get")}  lat s=${lat("steer", MATCHED ? SETTLE_MS : 0)}ms lp*=${lat("lightpanda", SETTLE_MS)}ms`);
}
