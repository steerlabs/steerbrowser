/**
 * Analyze a V8 .cpuprofile to find hot paths in YT bundle execution.
 * Outputs: top N functions by self time, top N by total time, and
 * a breakdown by category (proxy/dom/v8/user-script).
 */
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? "./CPU.yt-after-dom.cpuprofile";
const profile = JSON.parse(readFileSync(path, "utf8"));

interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
  hitCount?: number;
  children?: number[];
}

const nodes: Node[] = profile.nodes;
const samples: number[] = profile.samples;
const timeDeltas: number[] = profile.timeDeltas;

const byId = new Map<number, Node>();
for (const n of nodes) byId.set(n.id, n);

const parentOf = new Map<number, number>();
for (const n of nodes) {
  for (const cid of n.children ?? []) parentOf.set(cid, n.id);
}

// Compute self time per node (microseconds via timeDeltas in cpuprofile)
const selfTime = new Map<number, number>();
const totalTime = new Map<number, number>();
for (let i = 0; i < samples.length; i++) {
  const nodeId = samples[i];
  const dt = timeDeltas[i] ?? 0;
  selfTime.set(nodeId, (selfTime.get(nodeId) ?? 0) + dt);
}

// Total time = self + descendants. Walk up.
for (const [id, t] of selfTime) {
  let cur: number | undefined = id;
  while (cur !== undefined) {
    totalTime.set(cur, (totalTime.get(cur) ?? 0) + t);
    cur = parentOf.get(cur);
  }
}

const totalDuration = (profile.endTime - profile.startTime) / 1000; // ms
console.log(`Profile duration: ${totalDuration.toFixed(0)}ms, ${samples.length} samples`);
console.log();

// Top by self time
const topSelf = Array.from(selfTime.entries())
  .map(([id, t]) => ({ node: byId.get(id)!, t }))
  .filter((x) => x.node)
  .sort((a, b) => b.t - a.t)
  .slice(0, 40);

console.log("=== TOP 40 BY SELF TIME (microseconds) ===");
for (const { node, t } of topSelf) {
  const fn = node.callFrame.functionName || "(anonymous)";
  const url = node.callFrame.url || "";
  const short = url.split("/").slice(-2).join("/");
  const ms = (t / 1000).toFixed(1);
  console.log(`${ms.padStart(8)}ms  ${fn.padEnd(50)}  ${short}:${node.callFrame.lineNumber}`);
}

// Top by total time
const topTotal = Array.from(totalTime.entries())
  .map(([id, t]) => ({ node: byId.get(id)!, t }))
  .filter((x) => x.node)
  .sort((a, b) => b.t - a.t)
  .slice(0, 30);

console.log();
console.log("=== TOP 30 BY TOTAL TIME (microseconds) ===");
for (const { node, t } of topTotal) {
  const fn = node.callFrame.functionName || "(anonymous)";
  const url = node.callFrame.url || "";
  const short = url.split("/").slice(-2).join("/");
  const ms = (t / 1000).toFixed(1);
  console.log(`${ms.padStart(8)}ms  ${fn.padEnd(50)}  ${short}:${node.callFrame.lineNumber}`);
}

// Categorize self time
const cats = {
  proxy: 0,
  happyDom: 0,
  engineTs: 0,
  ytBundle: 0,
  v8Internal: 0,
  nodeInternal: 0,
  other: 0,
};
const catSamples: Record<string, number> = {};

for (const [id, t] of selfTime) {
  const node = byId.get(id);
  if (!node) continue;
  const url = node.callFrame.url ?? "";
  const fn = node.callFrame.functionName ?? "";
  let cat: keyof typeof cats;

  if (fn.startsWith("Proxy.") || fn.includes("Proxy") || fn.includes("wrapHostValue") || fn.includes("makeWindowProxy")) {
    cat = "proxy";
  } else if (url.includes("happy-dom")) {
    cat = "happyDom";
  } else if (url.includes("/src/renderer/") || url.includes("/src/browser/") || url.includes("/src/fingerprint/")) {
    cat = "engineTs";
  } else if (url.includes("googlevideo") || url.includes("youtube") || url.includes("ytimg") || url.includes("kevlar") || url === "" && fn === "") {
    cat = "ytBundle";
  } else if (url.startsWith("node:")) {
    cat = "nodeInternal";
  } else if (url === "" || fn.startsWith("(") || url.includes("internal/")) {
    cat = "v8Internal";
  } else {
    cat = "other";
  }
  cats[cat] += t;
  catSamples[cat] = (catSamples[cat] ?? 0) + 1;
}

const totalCat = Object.values(cats).reduce((a, b) => a + b, 0);
console.log();
console.log("=== SELF-TIME BY CATEGORY ===");
for (const [k, v] of Object.entries(cats).sort((a, b) => b[1] - a[1])) {
  const ms = (v / 1000).toFixed(0);
  const pct = ((v / totalCat) * 100).toFixed(1);
  console.log(`${ms.padStart(8)}ms  ${pct.padStart(5)}%  ${k}  (${catSamples[k] ?? 0} unique nodes)`);
}

// Find the call paths leading to top hot nodes
console.log();
console.log("=== TOP 10 HOT PATHS ===");
function pathTo(id: number): string {
  const segments: string[] = [];
  let cur: number | undefined = id;
  while (cur !== undefined) {
    const n = byId.get(cur);
    if (!n) break;
    segments.unshift(n.callFrame.functionName || "(anon)");
    cur = parentOf.get(cur);
  }
  return segments.slice(-6).join(" > ");
}
for (const { node, t } of topSelf.slice(0, 10)) {
  console.log(`  ${(t / 1000).toFixed(1)}ms  ${pathTo(node.id)}`);
}
