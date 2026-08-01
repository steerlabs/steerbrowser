/**
 * Proper diff of internal s() calls between ours (/tmp/ours-internal-s.json)
 * and Chrome (/tmp/chrome-internal-s.json).
 *
 * Goal: identify which signal keys Chrome collects that we don't, and which
 * values differ even when both collect the same key.
 */
import fs from "node:fs";

type Entry = [string, unknown];
const ours = JSON.parse(fs.readFileSync("/tmp/ours-internal-s.json", "utf8"));
const chrome = JSON.parse(fs.readFileSync("/tmp/chrome-internal-s.json", "utf8"));

// ours-internal-s.json shape: { count, entries: [[k, v], ...] }
// chrome-internal-s.json shape: directly an array [[k, v], ...]
const oursEntries: Entry[] = Array.isArray(ours) ? ours : ours.entries;
const chrEntries: Entry[] = Array.isArray(chrome) ? chrome : chrome.entries;

console.log(`OURS entries: ${oursEntries.length}`);
console.log(`CHR  entries: ${chrEntries.length}`);

// Group by key. Some keys appear multiple times.
const groupByKey = (list: Entry[]) => {
  const m = new Map<string, unknown[]>();
  for (const [k, v] of list) {
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(v);
  }
  return m;
};
const ourMap = groupByKey(oursEntries);
const chrMap = groupByKey(chrEntries);

const ourKeys = new Set(ourMap.keys());
const chrKeys = new Set(chrMap.keys());

const onlyInChrome = [...chrKeys].filter(k => !ourKeys.has(k)).sort();
const onlyInOurs = [...ourKeys].filter(k => !chrKeys.has(k)).sort();
const common = [...chrKeys].filter(k => ourKeys.has(k)).sort();

console.log(`\nKeys ONLY in Chrome (${onlyInChrome.length}):`);
for (const k of onlyInChrome) {
  const vals = chrMap.get(k)!;
  console.log(`  ${k}: (${vals.length}x) ${JSON.stringify(vals[0])?.slice(0, 80)}`);
}

console.log(`\nKeys ONLY in ours (${onlyInOurs.length}):`);
for (const k of onlyInOurs) {
  const vals = ourMap.get(k)!;
  console.log(`  ${k}: (${vals.length}x) ${JSON.stringify(vals[0])?.slice(0, 80)}`);
}

console.log(`\nCommon keys with DIFFERING first values (${common.length} common):`);
let diffCount = 0;
for (const k of common) {
  const ov = JSON.stringify(ourMap.get(k)![0]);
  const cv = JSON.stringify(chrMap.get(k)![0]);
  if (ov !== cv) {
    diffCount++;
    console.log(`  ${k}:`);
    console.log(`    ours: ${ov?.slice(0, 120)}`);
    console.log(`    chr:  ${cv?.slice(0, 120)}`);
  }
}
console.log(`\nDiffering common values: ${diffCount}`);

console.log(`\nCommon keys with DIFFERING call counts:`);
for (const k of common) {
  const oc = ourMap.get(k)!.length, cc = chrMap.get(k)!.length;
  if (oc !== cc) console.log(`  ${k}: ours=${oc} chr=${cc}`);
}
