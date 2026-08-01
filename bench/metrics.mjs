// Measurement helpers: process-tree memory/CPU sampling and content-accuracy
// scoring. macOS-oriented (uses `ps`). RSS is summed over each engine's live
// process tree. The async sampler also retains CPU counters for observed
// children after they exit so short-lived renderers are not silently erased.

import { execFile, execSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function parseProcessSnapshot(raw) {
  const map = new Map();
  for (const line of raw.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/);
    if (!m) continue;
    map.set(Number(m[1]), { ppid: Number(m[2]), rssKb: Number(m[3]), cpuSec: parseCpuTime(m[4]) });
  }
  return map;
}

/** One snapshot of every process: pid -> {ppid, rssKb, cpuSec}. */
function processSnapshot() {
  // `ps -Ao pid=,ppid=,rss=,time=` — rss in KB, time as [[dd-]hh:]mm:ss[.ss].
  const raw = execSync("ps -Ao pid=,ppid=,rss=,time=", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return parseProcessSnapshot(raw);
}

/** Async `ps` snapshot. Unlike execSync, this does not pause the benchmark
 * client's event loop while navigations and CDP/HTTP responses are in flight. */
async function processSnapshotAsync() {
  const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,ppid=,rss=,time="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return parseProcessSnapshot(stdout);
}

function parseCpuTime(t) {
  // Formats: "mm:ss.ss", "hh:mm:ss", "dd-hh:mm:ss".
  let days = 0;
  let rest = t;
  const dash = rest.indexOf("-");
  if (dash >= 0) { days = Number(rest.slice(0, dash)); rest = rest.slice(dash + 1); }
  const parts = rest.split(":").map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return days * 86400 + sec;
}

/** Every pid in the trees rooted at `rootPids` (inclusive), per one snapshot. */
export function processTree(rootPids, snapshot = processSnapshot()) {
  const children = new Map();
  for (const [pid, { ppid }] of snapshot) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const seen = new Set();
  const stack = [...rootPids];
  while (stack.length) {
    const pid = stack.pop();
    if (seen.has(pid) || !snapshot.has(pid)) continue;
    seen.add(pid);
    for (const c of children.get(pid) ?? []) stack.push(c);
  }
  return { pids: [...seen], snapshot };
}

/** Summed RSS (MB) and cumulative CPU (seconds) across the process trees. */
export function sampleTrees(rootPids) {
  const snapshot = processSnapshot();
  const { pids } = processTree(rootPids, snapshot);
  let rssKb = 0;
  let cpuSec = 0;
  for (const pid of pids) {
    const p = snapshot.get(pid);
    if (!p) continue;
    rssKb += p.rssKb;
    cpuSec += p.cpuSec;
  }
  return { rssMb: rssKb / 1024, cpuSec, procCount: pids.length };
}

/** Async counterpart used by latency-sensitive benchmark clients. */
export async function sampleTreesAsync(rootPids) {
  const snapshot = await processSnapshotAsync();
  const { pids } = processTree(rootPids, snapshot);
  let rssKb = 0;
  let cpuSec = 0;
  const cpuByPid = new Map();
  for (const pid of pids) {
    const p = snapshot.get(pid);
    if (!p) continue;
    rssKb += p.rssKb;
    cpuSec += p.cpuSec;
    cpuByPid.set(pid, p.cpuSec);
  }
  return { rssMb: rssKb / 1024, cpuSec, procCount: pids.length, cpuByPid };
}

/**
 * A lightweight background sampler that records the PEAK summed RSS of the
 * given process trees while a workload runs. Returns a stop() that yields
 * the peak. CPU is read as a start/stop delta (cumulative), which is more
 * accurate than sampling.
 */
export function startSampler(rootPidsFn, intervalMs = 250) {
  let peakRssMb = 0;
  const startCpu = sampleTrees(rootPidsFn());
  const timer = setInterval(() => {
    try {
      const s = sampleTrees(rootPidsFn());
      if (s.rssMb > peakRssMb) peakRssMb = s.rssMb;
    } catch { /* process may have exited */ }
  }, intervalMs);
  return () => {
    clearInterval(timer);
    const end = sampleTrees(rootPidsFn());
    return {
      peakRssMb: Math.max(peakRssMb, end.rssMb),
      endRssMb: end.rssMb,
      cpuSec: Math.max(0, end.cpuSec - startCpu.cpuSec),
      procCount: end.procCount,
    };
  };
}

/**
 * Non-blocking process-tree sampler.
 *
 * `startSampler` is retained for compatibility, but its synchronous `ps`
 * snapshots pause Node's event loop and therefore must not surround a wall
 * latency/throughput measurement. This sampler launches `ps` asynchronously
 * and coalesces ticks so a slow snapshot never creates a process queue.
 *
 * Usage:
 *   const stop = await startAsyncSampler(rootPids, 250);
 *   await resourceOnlyWorkload();
 *   const resources = await stop();
 */
export async function startAsyncSampler(rootPidsOrFn, intervalMs = 250) {
  const roots = () => {
    const value = typeof rootPidsOrFn === "function" ? rootPidsOrFn() : rootPidsOrFn;
    return [...new Set((value || []).filter(Number.isFinite))];
  };
  const start = await sampleTreesAsync(roots());
  let peakRssMb = start.rssMb;
  const initialCpuByPid = new Map(start.cpuByPid);
  const lastCpuByPid = new Map(start.cpuByPid);
  let pending = null;
  let stopped = false;

  const record = (sample) => {
    if (sample.rssMb > peakRssMb) peakRssMb = sample.rssMb;
    for (const [pid, cpuSec] of sample.cpuByPid) {
      // A child absent from the initial snapshot was created by the
      // workload, so its pre-work CPU baseline is zero. Retaining its last
      // counter means a later exit no longer makes that CPU disappear.
      if (!initialCpuByPid.has(pid)) initialCpuByPid.set(pid, 0);
      lastCpuByPid.set(pid, cpuSec);
    }
  };

  const sample = () => {
    if (stopped || pending) return;
    pending = sampleTreesAsync(roots())
      .then(record)
      .catch(() => { /* process may have exited */ })
      .finally(() => { pending = null; });
  };
  const timer = setInterval(sample, intervalMs);

  return async () => {
    stopped = true;
    clearInterval(timer);
    if (pending) await pending;
    const end = await sampleTreesAsync(roots());
    record(end);
    let cpuSec = 0;
    for (const [pid, finalCpu] of lastCpuByPid) {
      cpuSec += Math.max(0, finalCpu - (initialCpuByPid.get(pid) ?? 0));
    }
    return {
      peakRssMb: Math.max(peakRssMb, end.rssMb),
      endRssMb: end.rssMb,
      cpuSec,
      procCount: end.procCount,
    };
  };
}

export function pidsOnPort(port) {
  try {
    const out = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}'`, { encoding: "utf8" });
    return [...new Set(out.split("\n").map((s) => Number(s.trim())).filter(Boolean))];
  } catch { return []; }
}

/** All pids whose command line contains `needle` (used to find a launched
 *  browser's whole process tree by its unique --user-data-dir). */
export function pidsMatchingCmd(needle) {
  try {
    const raw = execSync("ps -Ao pid=,command=", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const pids = [];
    for (const line of raw.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (m && m[2].includes(needle)) pids.push(Number(m[1]));
    }
    return pids;
  } catch { return []; }
}

// ---------- content-accuracy scoring ----------

export function normalizeText(s) {
  return String(s || "")
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .toLowerCase();
}

function tokens(s) {
  return normalizeText(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
}

function bigrams(toks) {
  const set = new Set();
  for (let i = 0; i < toks.length - 1; i++) set.add(toks[i] + " " + toks[i + 1]);
  return set;
}

/**
 * Accuracy of a candidate render vs the ground-truth render (headless
 * Chromium). Returns:
 *  - jaccard: word-bigram Jaccard overlap (order-robust, length-robust).
 *  - recall: fraction of ground-truth unique tokens present in candidate.
 *    The caller defines the surface: matched rendered DOM in the primary
 *    corpus score, or Chromium innerText in the separately labeled
 *    human-visible coverage diagnostic.
 *  - precision: fraction of candidate unique tokens present in ground truth.
 *  - f1: harmonic mean of unique-token precision and recall.
 *  - lenRatio: candidate length / ground-truth length (spots truncation/bloat).
 */
export function accuracy(candidate, groundTruth) {
  const gtTok = tokens(groundTruth);
  const cdTok = tokens(candidate);
  if (gtTok.length === 0) {
    return {
      jaccard: null,
      recall: null,
      precision: null,
      f1: null,
      lenRatio: null,
      groundTruthUnique: 0,
      candidateUnique: new Set(cdTok).size,
      intersectionUnique: 0,
      note: "empty ground truth",
    };
  }
  const gtSet = new Set(gtTok);
  const cdSet = new Set(cdTok);
  let inter = 0;
  for (const w of gtSet) if (cdSet.has(w)) inter++;
  const recall = inter / gtSet.size;
  const precision = cdSet.size > 0 ? inter / cdSet.size : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const gtBi = bigrams(gtTok);
  const cdBi = bigrams(cdTok);
  let biInter = 0;
  for (const b of gtBi) if (cdBi.has(b)) biInter++;
  const union = gtBi.size + cdBi.size - biInter;
  const jaccard = union > 0 ? biInter / union : null;
  return {
    jaccard: round(jaccard),
    recall: round(recall),
    precision: round(precision),
    f1: round(f1),
    lenRatio: round(cdTok.length / gtTok.length),
    groundTruthUnique: gtSet.size,
    candidateUnique: cdSet.size,
    intersectionUnique: inter,
  };
}

export function factRecall(text, facts) {
  if (!facts || facts.length === 0) return null;
  const hay = normalizeText(text);
  const hit = facts.filter((f) => hay.includes(normalizeText(f))).length;
  return round(hit / facts.length);
}

export function median(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).slice().sort((x, y) => x - y);
  if (a.length === 0) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Linear-interpolated percentile (R-7 / NumPy default). */
export function percentile(xs, q) {
  const a = xs.filter((x) => Number.isFinite(x)).slice().sort((x, y) => x - y);
  if (a.length === 0) return null;
  if (q <= 0) return a[0];
  if (q >= 1) return a[a.length - 1];
  const index = (a.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return a[lo];
  return a[lo] + (a[hi] - a[lo]) * (index - lo);
}

export function round(x, d = 3) {
  if (x === null || x === undefined || !Number.isFinite(x)) return x ?? null;
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
