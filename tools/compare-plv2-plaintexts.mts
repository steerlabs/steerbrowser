/**
 * Compare the DataDome interstitial plaintext buffer captured from our stack
 * against the equivalent captured from real Chrome (via the Chrome extension).
 *
 * Inputs:
 *   /tmp/plv2-our-live-buf*.bin          — buffers captured by `capture-plv2-plaintext.mts`
 *   /tmp/chrome-plv2-capture.json        — the extension popup "Copy newest JSON" dump
 *
 * Strategy:
 *   1. Load both side's buffers. The plaintext candidate on each side is the
 *      largest non-WASM buffer (ours: ~3829 bytes, chrome: similar shape).
 *   2. Align by size. If the sizes differ, we already found a divergence:
 *      the VM wrote different numbers of bytes, which means different fields.
 *   3. If sizes match: diff byte-by-byte. Bucket mismatches into runs.
 *   4. For each mismatched run: print the byte offsets, the value on each
 *      side, and a best-guess interpretation (ASCII preview, if printable).
 *
 * Known structural pattern (observed on our side):
 *   The first 5 bytes are a header (02 e8 6f b3 62 on our side — will differ
 *   on chrome due to seed). After that, the buffer is a sequence of 6-byte
 *   field records: `OO 05 00 LL 00 00` where OO is a running offset cursor,
 *   LL is a u8 length, and the raw field data sits elsewhere in the buffer
 *   at the OO offset. This is a TLV-ish protocol.
 *
 * The script prints a human diff report and writes a machine-readable one
 * to /tmp/plv2-diff.json for later cross-referencing with trace-vm-access.mts
 * output (which API read correlates with each mismatched byte span).
 */

import fs from "node:fs";
import path from "node:path";

const OUR_BUF_GLOB = /^plv2-our-live-buf(\d+)-size(\d+)\.bin$/;
const CHROME_CAPTURE = "/tmp/chrome-plv2-capture.json";
const OUT_JSON = "/tmp/plv2-diff.json";

function loadOurBuffers(): Array<{ id: number; size: number; bytes: Buffer }> {
  const files = fs.readdirSync("/tmp").filter((f) => OUR_BUF_GLOB.test(f));
  return files
    .map((f) => {
      const m = OUR_BUF_GLOB.exec(f)!;
      const id = parseInt(m[1]!, 10);
      const size = parseInt(m[2]!, 10);
      const bytes = fs.readFileSync(path.join("/tmp", f));
      return { id, size, bytes };
    })
    .sort((a, b) => a.id - b.id);
}

function loadChromeCapture(): any | null {
  if (!fs.existsSync(CHROME_CAPTURE)) return null;
  const raw = fs.readFileSync(CHROME_CAPTURE, "utf8");
  try { return JSON.parse(raw); } catch (e) {
    console.error(`Failed to parse ${CHROME_CAPTURE}:`, (e as Error).message);
    return null;
  }
}

function firstBytesAreWasmMagic(buf: Buffer | number[]): boolean {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return b.length >= 4 && b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;
}

// The 3829-byte buffer from the DataDome VM always starts with this 5-byte
// header regardless of browser/session. It's essentially a protocol magic.
const DD_PLV2_HEADER = Buffer.from([0x02, 0xe8, 0x6f, 0xb3, 0x62]);

function bytesStartWith(buf: Buffer | number[], prefix: Buffer): boolean {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (b[i] !== prefix[i]) return false;
  return true;
}

function pickPlaintextCandidate(
  buffers: Array<{ id: number; size: number; bytes: Buffer | number[] }>,
): { id: number; size: number; bytes: Buffer } | null {
  // Preferred: buffer whose first 5 bytes match the DataDome plaintext magic.
  const magicMatch = buffers.find((b) => bytesStartWith(b.bytes, DD_PLV2_HEADER));
  if (magicMatch) {
    return {
      id: magicMatch.id,
      size: magicMatch.size,
      bytes: Buffer.isBuffer(magicMatch.bytes) ? magicMatch.bytes : Buffer.from(magicMatch.bytes),
    };
  }
  // Fallback: largest non-WASM, non-256-byte buffer.
  const candidates = buffers
    .filter((b) => b.size !== 256 && !firstBytesAreWasmMagic(b.bytes))
    .sort((a, b) => b.size - a.size);
  if (candidates.length === 0) return null;
  const c = candidates[0]!;
  return { id: c.id, size: c.size, bytes: Buffer.isBuffer(c.bytes) ? c.bytes : Buffer.from(c.bytes) };
}

function chromeBufsFromDump(dump: any): Array<{ id: number; size: number; bytes: number[] }> {
  // Try snapshots in priority order: atPreNav > atSend > atCallback > live
  const record = dump?.dump ?? dump;
  const buckets = [
    record?.snapshotAtPreNav,
    record?.snapshotAtSend,
    record?.snapshotAtCallback,
    record?.liveSnapshot,
  ];
  for (const snap of buckets) {
    if (Array.isArray(snap) && snap.length > 0) {
      return snap.filter((b: any) => b && Array.isArray(b.bytes));
    }
  }
  return [];
}

function diffBytes(a: Buffer, b: Buffer): Array<{ offset: number; runLen: number; a: number[]; b: number[] }> {
  const runs: Array<{ offset: number; runLen: number; a: number[]; b: number[] }> = [];
  const minLen = Math.min(a.length, b.length);
  let i = 0;
  while (i < minLen) {
    if (a[i] !== b[i]) {
      const start = i;
      const aRun: number[] = [];
      const bRun: number[] = [];
      while (i < minLen && a[i] !== b[i]) {
        aRun.push(a[i]!);
        bRun.push(b[i]!);
        i++;
      }
      runs.push({ offset: start, runLen: aRun.length, a: aRun, b: bRun });
    } else {
      i++;
    }
  }
  if (a.length !== b.length) {
    runs.push({
      offset: minLen,
      runLen: Math.abs(a.length - b.length),
      a: a.length > b.length ? Array.from(a.subarray(minLen)) : [],
      b: b.length > a.length ? Array.from(b.subarray(minLen)) : [],
    });
  }
  return runs;
}

function hexPreview(arr: number[], maxLen = 32): string {
  return arr.slice(0, maxLen).map((b) => b.toString(16).padStart(2, "0")).join(" ") +
    (arr.length > maxLen ? ` ... (+${arr.length - maxLen} more)` : "");
}

function asciiPreview(arr: number[], maxLen = 32): string {
  return arr.slice(0, maxLen)
    .map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "."))
    .join("");
}

// Main
const ourBuffers = loadOurBuffers();
console.log(`Our buffers captured: ${ourBuffers.length}`);
for (const b of ourBuffers.slice(0, 10)) {
  const header = b.bytes.length >= 4 ? Array.from(b.bytes.subarray(0, 4)).map((x) => x.toString(16).padStart(2, "0")).join("") : "";
  const wasm = firstBytesAreWasmMagic(b.bytes);
  console.log(`  id=${b.id} size=${b.size} header=${header} ${wasm ? "(WASM)" : ""}`);
}

const ourCandidate = pickPlaintextCandidate(ourBuffers);
if (!ourCandidate) {
  console.error("No plaintext candidate on our side. Run tools/capture-plv2-plaintext.mts first.");
  process.exit(1);
}
console.log(`\nOur plaintext candidate: buf${ourCandidate.id} size=${ourCandidate.size}`);

const chromeDump = loadChromeCapture();
if (!chromeDump) {
  console.log(`\n⚠ ${CHROME_CAPTURE} not found yet.`);
  console.log("Steps to populate it:");
  console.log("  1. chrome://extensions → Developer Mode → Load unpacked");
  console.log(`     Select: ${path.resolve("tools/plv2-chrome-extension")}`);
  console.log("  2. Visit https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco in a NEW tab");
  console.log("  3. Wait 10-20 seconds (DataDome interstitial will redirect to captcha)");
  console.log("  4. Click the extension popup icon → 'Copy newest JSON'");
  console.log(`  5. Paste into ${CHROME_CAPTURE}`);
  console.log("  6. Re-run this tool.");
  process.exit(0);
}

const chromeBufs = chromeBufsFromDump(chromeDump);
console.log(`\nChrome buffers in dump: ${chromeBufs.length}`);
for (const b of chromeBufs.slice(0, 10)) {
  const header = b.bytes.slice(0, 4).map((x) => x.toString(16).padStart(2, "0")).join("");
  const wasm = firstBytesAreWasmMagic(b.bytes);
  console.log(`  id=${b.id} size=${b.size} header=${header} ${wasm ? "(WASM)" : ""}`);
}

const chromeCandidate = pickPlaintextCandidate(chromeBufs.map((b) => ({ id: b.id, size: b.size, bytes: b.bytes })));
if (!chromeCandidate) {
  console.error("No plaintext candidate on Chrome side.");
  process.exit(1);
}
console.log(`Chrome plaintext candidate: buf${chromeCandidate.id} size=${chromeCandidate.size}`);

// Compare
if (ourCandidate.size !== chromeCandidate.size) {
  console.log(`\n⚠ SIZE MISMATCH: ours=${ourCandidate.size}, chrome=${chromeCandidate.size}`);
  console.log("  (different field count or a length field wrote a different u8/u16)");
}

const runs = diffBytes(ourCandidate.bytes, chromeCandidate.bytes);
const totalDiffBytes = runs.reduce((sum, r) => sum + r.runLen, 0);
const commonBytes = Math.min(ourCandidate.size, chromeCandidate.size);
console.log(`\nByte-level diff: ${runs.length} mismatch runs, ${totalDiffBytes} total bytes differ out of ${commonBytes} compared`);

// Print the first 30 runs in detail
console.log("\n=== MISMATCH RUNS ===");
for (const r of runs.slice(0, 30)) {
  console.log(
    `  offset=${r.offset.toString().padStart(5)} len=${r.runLen.toString().padStart(4)} ` +
    `ours=[${hexPreview(r.a, 16)}] chrome=[${hexPreview(r.b, 16)}] ` +
    `(ascii ours="${asciiPreview(r.a, 16)}" chrome="${asciiPreview(r.b, 16)}")`,
  );
}
if (runs.length > 30) console.log(`  ... (+${runs.length - 30} more runs)`);

fs.writeFileSync(
  OUT_JSON,
  JSON.stringify(
    {
      oursBuf: { id: ourCandidate.id, size: ourCandidate.size },
      chromeBuf: { id: chromeCandidate.id, size: chromeCandidate.size },
      totalDiffBytes,
      commonBytes,
      runs,
    },
    null,
    2,
  ),
);
console.log(`\nWrote detailed diff to ${OUT_JSON}`);
