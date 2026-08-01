/**
 * Decode a captured TLS ClientHello bytes file. Print structural breakdown
 * for byte-level diff: cipher suites, extensions (type + length + first
 * 64 bytes of body in hex).
 *
 * Usage:
 *   npx tsx tools/tls-ch-decode.mts /tmp/our-ch.bin
 *   npx tsx tools/tls-ch-decode.mts /tmp/our-ch.bin /tmp/chrome-ch.bin   # diff mode
 */
import fs from "node:fs";

interface Extension {
  type: number;
  length: number;
  body: Buffer;
}

interface ClientHello {
  recordVersion: string;
  recordLength: number;
  handshakeType: number;
  handshakeLength: number;
  legacyVersion: number;
  random: string;
  sessionId: string;
  cipherSuites: number[];
  compressionMethods: number[];
  extensions: Extension[];
  totalBytes: number;
}

function parseCH(buf: Buffer): ClientHello {
  let p = 0;
  const recordType = buf[p]; p++;
  if (recordType !== 0x16) throw new Error(`not a TLS handshake record: 0x${recordType.toString(16)}`);
  const recordVersion = `${buf[p]}.${buf[p + 1]}`; p += 2;
  const recordLength = buf.readUInt16BE(p); p += 2;
  const handshakeType = buf[p]; p++;
  if (handshakeType !== 1) throw new Error(`not a ClientHello: type=${handshakeType}`);
  const handshakeLength = (buf[p] << 16) | (buf[p + 1] << 8) | buf[p + 2]; p += 3;
  const legacyVersion = buf.readUInt16BE(p); p += 2;
  const random = buf.slice(p, p + 32).toString("hex"); p += 32;
  const sidLen = buf[p]; p++;
  const sessionId = buf.slice(p, p + sidLen).toString("hex"); p += sidLen;
  const csLen = buf.readUInt16BE(p); p += 2;
  const cipherSuites: number[] = [];
  for (let i = 0; i < csLen; i += 2) cipherSuites.push(buf.readUInt16BE(p + i));
  p += csLen;
  const cmLen = buf[p]; p++;
  const compressionMethods: number[] = [];
  for (let i = 0; i < cmLen; i++) compressionMethods.push(buf[p + i]);
  p += cmLen;
  const extLen = buf.readUInt16BE(p); p += 2;
  const extEnd = p + extLen;
  const extensions: Extension[] = [];
  while (p < extEnd) {
    const type = buf.readUInt16BE(p); p += 2;
    const length = buf.readUInt16BE(p); p += 2;
    const body = buf.slice(p, p + length);
    p += length;
    extensions.push({ type, length, body });
  }
  return {
    recordVersion, recordLength,
    handshakeType, handshakeLength,
    legacyVersion, random, sessionId,
    cipherSuites, compressionMethods, extensions,
    totalBytes: 5 + recordLength,
  };
}

const EXT_NAMES: Record<number, string> = {
  0: "server_name",
  5: "status_request",
  10: "supported_groups",
  11: "ec_point_formats",
  13: "signature_algorithms",
  16: "alpn",
  17: "status_request_v2",
  18: "signed_certificate_timestamp",
  21: "padding",
  22: "encrypt_then_mac",
  23: "extended_master_secret",
  27: "compress_certificate",
  35: "session_ticket",
  41: "pre_shared_key",
  43: "supported_versions",
  44: "cookie",
  45: "psk_key_exchange_modes",
  47: "certificate_authorities",
  49: "post_handshake_auth",
  50: "signature_algorithms_cert",
  51: "key_share",
  17513: "application_settings_old",
  17613: "application_settings_new",
  41770: "encrypted_client_hello_old",
  65037: "encrypted_client_hello",
  65281: "renegotiation_info",
};

function isGrease(n: number): boolean {
  // GREASE pattern: 0x?A?A where high and low nibble of each byte are A
  return (n & 0x0F0F) === 0x0A0A && (n & 0xF0F0) === ((n & 0xF000) | ((n & 0x00F0)));
}

function extName(type: number): string {
  if (EXT_NAMES[type]) return EXT_NAMES[type];
  if (isGrease(type)) return `GREASE(0x${type.toString(16)})`;
  return `unknown(${type})`;
}

function fmt(n: number): string {
  return `0x${n.toString(16).padStart(4, "0")}`;
}

function describe(label: string, ch: ClientHello): void {
  console.log(`\n=== ${label} (${ch.totalBytes} bytes total) ===`);
  console.log(`record: TLS ${ch.recordVersion}, len=${ch.recordLength}`);
  console.log(`legacy_version: ${fmt(ch.legacyVersion)} | session_id: ${ch.sessionId.length / 2}B`);
  console.log(`cipher_suites (${ch.cipherSuites.length}): ${ch.cipherSuites.map(fmt).join(",")}`);
  console.log(`extensions (${ch.extensions.length}):`);
  for (const e of ch.extensions) {
    const head = e.body.slice(0, 64).toString("hex");
    console.log(`  ${fmt(e.type).padEnd(8)} ${extName(e.type).padEnd(32)} len=${String(e.length).padStart(4)}  ${head}${e.body.length > 64 ? "..." : ""}`);
  }
}

function diff(a: ClientHello, b: ClientHello): void {
  console.log(`\n=== DIFF (a vs b) ===`);
  console.log(`total: a=${a.totalBytes}B  b=${b.totalBytes}B  Δ=${b.totalBytes - a.totalBytes}`);
  console.log(`legacy_version: a=${fmt(a.legacyVersion)} b=${fmt(b.legacyVersion)} ${a.legacyVersion === b.legacyVersion ? "✓" : "✗"}`);

  // Cipher suites — order matters but GREASE codepoints jitter
  const aCS = a.cipherSuites.map((n) => isGrease(n) ? "GREASE" : fmt(n));
  const bCS = b.cipherSuites.map((n) => isGrease(n) ? "GREASE" : fmt(n));
  console.log(`cipher_suites: ${aCS.join(",") === bCS.join(",") ? "✓" : "✗"}`);
  if (aCS.join(",") !== bCS.join(",")) {
    console.log(`  a: ${aCS.join(",")}`);
    console.log(`  b: ${bCS.join(",")}`);
  }

  // Extension SET (order randomized so just compare types as a set, ignoring GREASE codepoints)
  const aTypes = new Set(a.extensions.map((e) => isGrease(e.type) ? "GREASE" : e.type));
  const bTypes = new Set(b.extensions.map((e) => isGrease(e.type) ? "GREASE" : e.type));
  const onlyA = [...aTypes].filter((t) => !bTypes.has(t));
  const onlyB = [...bTypes].filter((t) => !aTypes.has(t));
  console.log(`extensions only in a: ${onlyA.length === 0 ? "(none)" : onlyA.map((t) => typeof t === "string" ? t : `${fmt(t)} ${extName(t)}`).join(", ")}`);
  console.log(`extensions only in b: ${onlyB.length === 0 ? "(none)" : onlyB.map((t) => typeof t === "string" ? t : `${fmt(t)} ${extName(t)}`).join(", ")}`);

  // For shared extensions, diff bodies
  const aMap = new Map<number | "GREASE", Extension>();
  for (const e of a.extensions) aMap.set(isGrease(e.type) ? "GREASE" : e.type, e);
  const bMap = new Map<number | "GREASE", Extension>();
  for (const e of b.extensions) bMap.set(isGrease(e.type) ? "GREASE" : e.type, e);
  console.log("\nshared extension body diff:");
  for (const [type, ea] of aMap) {
    const eb = bMap.get(type);
    if (!eb) continue;
    const aHex = ea.body.toString("hex");
    const bHex = eb.body.toString("hex");
    const ok = aHex === bHex;
    const tName = typeof type === "string" ? type : `${fmt(type)} ${extName(type)}`;
    if (!ok) {
      console.log(`  ✗ ${tName.padEnd(36)} a.len=${ea.length} b.len=${eb.length}`);
      // Show first 32 bytes of each for inspection
      console.log(`      a: ${ea.body.slice(0, 32).toString("hex")}`);
      console.log(`      b: ${eb.body.slice(0, 32).toString("hex")}`);
    } else {
      console.log(`  ✓ ${tName} (${ea.length}B identical)`);
    }
  }
}

const argv = process.argv.slice(2);
if (argv.length === 0) {
  console.error("usage: tls-ch-decode.mts <ch.bin> [other-ch.bin]");
  process.exit(1);
}
const a = parseCH(fs.readFileSync(argv[0]));
describe(argv[0], a);

if (argv[1]) {
  const b = parseCH(fs.readFileSync(argv[1]));
  describe(argv[1], b);
  diff(a, b);
}
