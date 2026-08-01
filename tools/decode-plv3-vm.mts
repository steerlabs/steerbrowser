/**
 * Module 872 (plv3 VM) has a hardcoded base64 bytecode inside its
 * exports. Memory layout per the decompiled VM:
 *   C = 5187   (bytecode start)
 *   B = 174304 (bytecode length)
 *   D = 4751   (instruction pointer slot)
 *   w = 4806   (stack pointer slot)
 *   f = 4827   (frame pointer slot)
 *   I = 4757   (scratch slot)
 *   n = 4781   (halt flag slot)
 *   E = 4821   (current-opcode slot)
 *
 * The bytecode starts with structured 5-byte records: `[u16-offset,
 * u8 zero, u8 length, u8 zero]`. These are a LOOKUP TABLE mapping
 * bytecode offsets to entry points / data regions. Decode them to
 * map where each signal-collection opcode lives.
 */
import fs from "node:fs";

// Extract the base64 bytecode from module 872 in the interstitial.
const vm = fs.readFileSync("/tmp/dd-re/vm-line-100.pretty.js", "utf8");
const match = vm.match(/"(tAA[A-Za-z0-9+\/=]+)"/);
if (!match) {
  console.error("couldn't find the plv3 bytecode literal");
  process.exit(1);
}
const base64 = match[1]!;
console.log(`base64 len: ${base64.length}`);
const bytes = Buffer.from(base64, "base64");
console.log(`raw bytes: ${bytes.length}`);

// First 5-byte records (the offset:length table)
console.log("\nFirst 40 records (offset→length):");
for (let i = 0; i < Math.min(200, bytes.length); i += 5) {
  const off = bytes[i] | (bytes[i + 1] << 8);
  const zero1 = bytes[i + 2];
  const len = bytes[i + 3];
  const zero2 = bytes[i + 4];
  console.log(`  [${(i / 5).toString().padStart(3)}] offset=${off.toString().padStart(5)} len=${len.toString().padStart(3)} ${zero1 !== 0 || zero2 !== 0 ? "ZZ=" + zero1 + "," + zero2 : ""}`);
  if (i > 300) break;
}
