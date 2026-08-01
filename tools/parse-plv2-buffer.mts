/**
 * Structural parser for the 3829-byte plaintext buffer.
 *
 * Observed header: `02 e8 6f b3 62` — 5 bytes, maybe magic + something.
 *
 * Observed records: 5-6 byte fixed-size entries `XX 05 00 LL 00 00` where:
 *   - XX is the CUMULATIVE offset where that field's data lives
 *   - 05 is a type tag (always 5 in our sample?)
 *   - LL is field length (u8 little-endian)
 *   - 00 00 padding
 *
 * The offsets increment by the field's length, and point somewhere into
 * the buffer beyond the metadata table.
 *
 * This tool hypothesis-tests that layout: parses the buffer, prints each
 * field's (offset, length, type, data). If the ASCII of the data is
 * meaningful (UA string, navigator values, canvas hash) we've confirmed.
 */

import fs from "node:fs";

const INPUT = process.argv[2] ?? "/tmp/plv2-our-live-buf3-size3829.bin";

if (!fs.existsSync(INPUT)) {
  console.error(`File not found: ${INPUT}`);
  process.exit(1);
}

const bytes = fs.readFileSync(INPUT);
console.log(`Buffer: ${INPUT}`);
console.log(`Length: ${bytes.length} bytes`);
console.log(`First 16:  ${Array.from(bytes.subarray(0, 16)).map((b) => b.toString(16).padStart(2, "0")).join(" ")}`);

// Try to parse assuming:
// - 4-byte header: magic + count/offset
// - Then a record table: each record is 6 bytes [offset_u16_le] [type=05] [00] [length_u8] [00] [00]
//   OR 5 bytes [type=05] [00] [length_u8] [00] [00] with offset implicit

function tryLayout(headerLen: number, recordLen: number, offsetField: "inline" | "running"): {
  records: Array<{ metaOffset: number; dataOffset: number; type: number; length: number; data: Buffer; ascii: string }>;
  coverage: number;
} {
  const records: Array<{ metaOffset: number; dataOffset: number; type: number; length: number; data: Buffer; ascii: string }> = [];
  let dataCursor = headerLen; // where the first field's data starts
  let i = headerLen;
  // First try: read records until we hit non-record data (length=0 or type!=5)
  while (i + recordLen <= bytes.length) {
    let offset: number;
    let type: number;
    let length: number;
    if (offsetField === "inline" && recordLen === 6) {
      // 6-byte record: [offset_lo] [type] [flag] [length] [00] [00]
      offset = bytes[i]!;
      type = bytes[i + 1]!;
      length = bytes[i + 3]!;
      if (type !== 5 || bytes[i + 2] !== 0 || bytes[i + 4] !== 0 || bytes[i + 5] !== 0) break;
    } else if (offsetField === "running" && recordLen === 5) {
      // 5-byte record: [type] [flag] [length] [00] [00], offset derived
      type = bytes[i]!;
      length = bytes[i + 2]!;
      if (type !== 5 || bytes[i + 1] !== 0 || bytes[i + 3] !== 0 || bytes[i + 4] !== 0) break;
      offset = dataCursor;
    } else {
      break;
    }
    if (length === 0 || offset + length > bytes.length) break;
    const data = bytes.subarray(offset, offset + length);
    const ascii = Array.from(data).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    records.push({ metaOffset: i, dataOffset: offset, type, length, data: Buffer.from(data), ascii });
    i += recordLen;
    dataCursor += length;
    if (records.length > 500) break;
  }
  let coverage = headerLen + records.length * recordLen;
  if (records.length > 0) {
    const last = records[records.length - 1]!;
    coverage = Math.max(coverage, last.dataOffset + last.length);
  }
  return { records, coverage };
}

// Try a few layouts
const layouts = [
  { name: "6-byte record [offset,type,flag,length,0,0] header=5", h: 5, rl: 6, offsetField: "inline" as const },
  { name: "5-byte record [type,flag,length,0,0] + running header=5", h: 5, rl: 5, offsetField: "running" as const },
  { name: "5-byte record + running header=4", h: 4, rl: 5, offsetField: "running" as const },
  { name: "6-byte record header=4", h: 4, rl: 6, offsetField: "inline" as const },
];

let best: (ReturnType<typeof tryLayout> & { name: string; headerLen: number; recordLen: number }) | null = null;
for (const layout of layouts) {
  const r = tryLayout(layout.h, layout.rl, layout.offsetField);
  const coverageRatio = r.coverage / bytes.length;
  console.log(`  [${layout.name}] → ${r.records.length} records, coverage ${r.coverage}/${bytes.length} (${(coverageRatio * 100).toFixed(1)}%)`);
  if (!best || r.records.length > best.records.length) {
    best = { ...r, name: layout.name, headerLen: layout.h, recordLen: layout.rl };
  }
}

if (!best || best.records.length === 0) {
  console.log("No layout produced a sensible record list. Raw hex dump:");
  for (let row = 0; row < Math.min(bytes.length, 128); row += 16) {
    const chunk = bytes.subarray(row, row + 16);
    const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const asc = Array.from(chunk).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    console.log(`  ${row.toString(16).padStart(4, "0")}  ${hex.padEnd(47)}  ${asc}`);
  }
  process.exit(0);
}

console.log(`\n=== BEST LAYOUT: ${best.name} ===`);
console.log(`Header: ${Array.from(bytes.subarray(0, best.headerLen)).map((b) => b.toString(16).padStart(2, "0")).join(" ")}`);
console.log(`Records: ${best.records.length}`);
console.log(`\nField #   metaAt   dataAt   type  len   data (hex)                            ascii`);
for (const [idx, r] of best.records.entries()) {
  const hex = Array.from(r.data).slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join(" ");
  const hexPad = hex.padEnd(47);
  console.log(
    `  ${idx.toString().padStart(3)}   ` +
    `${r.metaOffset.toString().padStart(5)}  ` +
    `${r.dataOffset.toString().padStart(5)}  ` +
    `${r.type.toString().padStart(3)}  ` +
    `${r.length.toString().padStart(3)}   ` +
    `${hexPad}  "${r.ascii.slice(0, 40)}"`,
  );
  if (idx >= 80) {
    console.log(`  ... (+${best.records.length - idx - 1} more)`);
    break;
  }
}
