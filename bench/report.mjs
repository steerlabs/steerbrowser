// Turn results/run.json into a readable Markdown report with aggregate +
// per-category tables and headline findings. Chromium's outerHTML-text is the
// matched-surface ground truth; steer, Lightpanda, curl, and plain GET are
// scored against it.
//
// Usage: node report.mjs [--in results/run.json] [--out results/report.md]

import { readFileSync, writeFileSync } from "node:fs";
import { median, percentile, round } from "./metrics.mjs";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const IN = arg("in", "results/run.json");
const OUT = arg("out", "results/report.md");
const data = JSON.parse(readFileSync(new URL(IN, import.meta.url), "utf8"));
const engines = data.meta.engines;
const matchedRepeatedMethodology = data.meta.scoredSurface === "outerHTML converted to text for every engine";

const mean = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x));
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
};
const pct = (x) => (x === null || x === undefined ? "—" : `${round(x * 100, 1)}%`);
const num = (x, u = "") => (x === null || x === undefined ? "—" : `${x}${u}`);

function agg(filterFn = () => true) {
  const rows = data.results.filter(filterFn);
  const out = {};
  for (const e of engines) {
    const recs = rows.map((r) => r.engines[e]).filter(Boolean);
    const matched = matchedRepeatedMethodology ? recs.map((r) => r.accuracy).filter(Boolean) : [];
    const visible = recs
      .map((r) => matchedRepeatedMethodology ? r.humanVisibleCoverage : r.accuracy)
      .filter(Boolean);
    const groundTruthUnique = matched.reduce((sum, value) => sum + (value.groundTruthUnique || 0), 0);
    const candidateUnique = matched.reduce((sum, value) => sum + (value.candidateUnique || 0), 0);
    const intersectionUnique = matched.reduce((sum, value) => sum + (value.intersectionUnique || 0), 0);
    const weightedRecall = groundTruthUnique ? intersectionUnique / groundTruthUnique : null;
    const weightedPrecision = candidateUnique ? intersectionUnique / candidateUnique : null;
    const weightedF1 = weightedRecall !== null
      && weightedPrecision !== null
      && weightedRecall + weightedPrecision > 0
      ? (2 * weightedRecall * weightedPrecision) / (weightedRecall + weightedPrecision)
      : null;
    const visibleGroundTruthUnique = visible.reduce((sum, value) => sum + (value.groundTruthUnique || 0), 0);
    const visibleIntersectionUnique = visible.reduce((sum, value) => sum + (value.intersectionUnique || 0), 0);
    out[e] = {
      latency: round(median(recs.map((r) => r.latencyMsMedian)), 0),
      latencyP95: round(percentile(recs.map((r) => r.latencyMsP95), 0.95), 0),
      rss: round(median(recs.map((r) => r.peakRssMb)), 0),
      cpu: round(median(recs.map((r) => r.cpuSec)), 2),
      jaccard: round(mean(matched.map((value) => value.jaccard)), 3),
      recall: round(mean(matched.map((value) => value.recall)), 3),
      precision: round(mean(matched.map((value) => value.precision)), 3),
      f1: round(mean(matched.map((value) => value.f1)), 3),
      weightedRecall: round(weightedRecall),
      weightedPrecision: round(weightedPrecision),
      weightedF1: round(weightedF1),
      humanVisibleRecall: round(mean(visible.map((value) => value.recall)), 3),
      humanVisibleWeightedRecall: round(visibleGroundTruthUnique ? visibleIntersectionUnique / visibleGroundTruthUnique : null),
      fact: round(mean(recs.map((r) => r.factRecall).filter((x) => x !== null)), 3),
      success: round(mean(recs.map((r) => Number.isFinite(r.successRate) ? r.successRate : (r.ok ? 1 : 0))), 3),
      n: recs.length,
    };
  }
  return out;
}

function table(title, a) {
  const L = [];
  L.push(`| engine | median task p50 / p95 task-tail | median peak RSS | median CPU | matched DOM macro recall | DOM precision / F1 | DOM token-weighted recall / F1 | human-visible token coverage macro / weighted | DOM bigram similarity | fact recall | success |`);
  L.push(`|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|`);
  for (const e of engines) {
    const r = a[e];
    const domGroundTruth = e === "chromium" && matchedRepeatedMethodology;
    const acc = domGroundTruth ? "ground truth" : pct(r.recall);
    const sim = domGroundTruth ? "1.000" : num(r.jaccard);
    const precisionF1 = domGroundTruth ? "ground truth" : `${pct(r.precision)} / ${pct(r.f1)}`;
    const weighted = domGroundTruth ? "ground truth" : `${pct(r.weightedRecall)} / ${pct(r.weightedF1)}`;
    const visible = e === "chromium" ? "ground truth" : `${pct(r.humanVisibleRecall)} / ${pct(r.humanVisibleWeightedRecall)}`;
    L.push(`| ${e} | ${num(r.latency, " ms")} / ${num(r.latencyP95, " ms")} | ${num(r.rss, " MB")} | ${num(r.cpu, " s")} | ${acc} | ${precisionF1} | ${weighted} | ${visible} | ${sim} | ${pct(r.fact)} | ${pct(r.success)} |`);
  }
  return `### ${title}\n\n${L.join("\n")}\n`;
}

const overall = agg();
const cats = [...new Set(data.results.map((r) => r.category))].sort();

let md = "";
md += `# steer vs headless Chromium vs Lightpanda vs curl — benchmark\n\n`;
md += `_Generated ${data.meta.when} · Node ${data.meta.node} · ${data.meta.platform} · ${data.meta.taskCount} tasks · ${data.meta.iterations} timed iterations/engine_\n\n`;
md += `**Engines.** \`curl\` = the host's actual curl executable following redirects and decoding compression, then HTML→text, with no JavaScript. \`get\` (when explicitly requested) = Node plain HTTP GET + HTML→text. \`chromium\` = real headless Chromium via Playwright and supplies both matched rendered-DOM ground truth and human-visible \`body.innerText\`. \`steer\` = our native engine via \`POST /browse\`. \`lightpanda\` = Lightpanda (open-source Zig headless browser, V8 + no rendering engine) via its CDP server; it identifies as \`Lightpanda/1.0\`, so bot-walled sites may treat it differently.\n\n`;
if (matchedRepeatedMethodology) {
  md += `**Two accuracy views.** Every script-capable client requests DOMContentLoaded plus the same ${data.meta.browserSettleMs} ms bounded settle. Steer's \`/browse\` workflow additionally performs its adaptive agent hydration settle, so latency is an agent-workflow comparison rather than pure engine-core timing; no settle is subtracted after the fact. **Matched DOM coverage** compares each rendered \`outerHTML\`→text to Chromium's rendered \`outerHTML\`→text; its precision/F1 penalize extra hidden or duplicate DOM. **Human-visible token coverage** asks whether candidate DOM text contains the unique tokens in Chromium \`body.innerText\`. That second number is useful recall, but is not a matched visible-text extraction: hidden candidate DOM can inflate it, so no visible precision/F1 is claimed. Macro scores weight sites equally; token-weighted scores weight by Chromium token count. Failed Chromium renders are excluded, and every repeated paired iteration is scored.\n\n`;
  md += `**Cost.** \`peak RSS\` is summed over each resident engine's live process tree during the render (Chromium spawns many helper processes; steer and Lightpanda are one daemon each). Curl is a fresh short-lived process per request, so its per-invocation CPU/RSS is measured in the separate controlled resource pass and is left blank here rather than misreported as zero. CPU retains cumulative counters for observed children even if they exit; a helper whose full lifetime falls between samples can still be missed. Latency reports the median of task p50s and the 95th percentile of task p95s, exposing rather than averaging away slow site classes. Process snapshots are asynchronous so the benchmark client is not synchronously paused during a render.\n\n`;
} else {
  md += `**Legacy methodology warning.** This input compared candidate DOM text to Chromium human-visible \`innerText\`; those historical recalls are shown only under human-visible coverage. It predates matched DOM extraction, repeated accuracy scoring, precision/F1, token-weighting, and p95 latency. Regenerate it with the current runner before drawing comparisons from missing fields.\n\n`;
  md += `**Cost.** Legacy \`peak RSS\` and \`CPU\` were sampled from each engine's live process tree and may omit helpers that exited between snapshots. Legacy latency is median warm wall-time.\n\n`;
}
md += `**Protocol/readiness asymmetry.** Steer's timed REST call returns rendered content plus its agent envelope (\`agentNext\`, challenge, and observation metadata), and its adaptive hydration settle runs in addition to the requested fixed wait. Chromium and Lightpanda are driven through CDP and then a separate \`Runtime.evaluate\` returns only \`outerHTML\`; Playwright does not expose comparable CDP wire-byte totals. ${matchedRepeatedMethodology ? "Matched DOM accuracy is content-only and fair across engines, but " : ""}end-to-end latency and payload overhead remain client-workflow measurements rather than identical engine-core operations.\n\n`;
md += `**Ordering.** Engine order is ${data.meta.order || "fixed in legacy result"}${data.meta.orderSeed !== undefined ? ` with seed ${data.meta.orderSeed}` : ""}.\n\n`;
md += `> Caveat: run on a quiet machine; background load invalidates RSS/CPU/latency. Accuracy is independent of machine load.\n\n`;

md += `## Headline (all tasks)\n\n${table("Overall", overall)}\n`;

// Compute a couple of honest headline ratios.
if (overall.steer && overall.chromium) {
  const rssX = overall.chromium.rss && overall.steer.rss ? round(overall.chromium.rss / overall.steer.rss, 1) : null;
  const latencyMultiple = overall.chromium.latency && overall.steer.latency
    ? round(overall.steer.latency / overall.chromium.latency, 1)
    : null;
  md += `**steer vs Chromium:** ~${num(rssX, "x")} less memory and ~${num(latencyMultiple, "x")} Chromium's median latency; matched DOM recall ${pct(overall.steer.recall)}, human-visible token coverage ${pct(overall.steer.humanVisibleRecall)}.\n\n`;
}
if (overall.lightpanda && overall.chromium) {
  const rssX = overall.chromium.rss && overall.lightpanda.rss ? round(overall.chromium.rss / overall.lightpanda.rss, 1) : null;
  const latencyMultiple = overall.chromium.latency && overall.lightpanda.latency
    ? round(overall.lightpanda.latency / overall.chromium.latency, 1)
    : null;
  md += `**lightpanda vs Chromium:** ~${num(rssX, "x")} less memory and ~${num(latencyMultiple, "x")} Chromium's median latency; matched DOM recall ${pct(overall.lightpanda.recall)}, human-visible token coverage ${pct(overall.lightpanda.humanVisibleRecall)}.\n\n`;
}
if (overall.get) {
  md += `**GET baseline:** matched DOM recall ${pct(overall.get.recall)}, human-visible token coverage ${pct(overall.get.humanVisibleRecall)}.\n\n`;
}
if (overall.curl) {
  md += `**curl baseline:** matched DOM recall ${pct(overall.curl.recall)}, human-visible token coverage ${pct(overall.curl.humanVisibleRecall)}.\n\n`;
}

md += `## By category\n\n`;
for (const c of cats) {
  md += table(`${c} (${data.results.filter((r) => r.category === c).length} tasks)`, agg((r) => r.category === c)) + "\n";
}

md += `## Per-task detail\n\n`;
md += `| task | category | ` + engines.map((e) => `${e} lat / rss / DOM recall+F1 / visible coverage`).join(" | ") + ` |\n`;
md += `|---|---|` + engines.map(() => "---").join("|") + `|\n`;
for (const r of data.results) {
  const cells = engines.map((e) => {
    const x = r.engines[e];
    if (!x) return "—";
    const matched = matchedRepeatedMethodology ? x.accuracy : null;
    const visible = matchedRepeatedMethodology ? x.humanVisibleCoverage : x.accuracy;
    const acc = e === "chromium"
      ? "GT"
      : `${pct(matched?.recall)} DOM r / ${pct(matched?.f1)} F1 / ${pct(visible?.recall)} visible`;
    const status = Number.isFinite(x.successRate) ? ` / ${pct(x.successRate)} ok` : "";
    return `${num(x.latencyMsMedian, "ms")} / ${num(x.peakRssMb, "MB")} / ${acc}${status}${x.ok ? "" : " ⚠"}${x.challenge ? ` (${x.challenge})` : ""}`;
  });
  md += `| ${r.id} | ${r.category} | ${cells.join(" | ")} |\n`;
}
md += `\n`;

writeFileSync(new URL(OUT, import.meta.url), md);
console.error(`[report] wrote ${OUT}`);
