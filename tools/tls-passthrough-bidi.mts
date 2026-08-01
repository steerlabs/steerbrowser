/**
 * Bidirectional TLS-passthrough capture. Logs every TLS record header
 * (5-byte type/version/length) for both directions so we can see the
 * server's response shape before any alert. Useful for diagnosing
 * post-ClientHello divergence — when impit fails with `IllegalParameter`
 * we can see WHICH server-side message preceded the alert (ServerHello,
 * EncryptedExtensions, Cert, CertVerify, Finished, etc.).
 *
 * Usage:
 *   npx tsx tools/tls-passthrough-bidi.mts --port 18443 \
 *     --upstream-host www.canada.ca --upstream-port 443 \
 *     --out /tmp/canada
 *
 * Writes:
 *   /tmp/canada.c2s.bin — raw client-to-server bytes
 *   /tmp/canada.s2c.bin — raw server-to-client bytes
 *   /tmp/canada.log     — annotated record stream
 *
 * Then in another terminal (impit):
 *   STEER_MITM_PROXY=http://127.0.0.1:18443 STEER_INSECURE_TLS=1 \
 *     npx tsx tools/probe-canada-publicbooks.mts
 *
 * Or for real Chrome:
 *   chrome --host-resolver-rules="MAP www.canada.ca:443 127.0.0.1:18443" \
 *     --ignore-certificate-errors https://www.canada.ca/
 */
import net from "node:net";
import fs from "node:fs";

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a, i, arr) => (a.startsWith("--") ? [a.slice(2), arr[i + 1]] : null))
    .filter(Boolean) as [string, string][]
);
const port = Number(args.port ?? 18443);
const upstreamHost = String(args["upstream-host"] ?? "www.canada.ca");
const upstreamPort = Number(args["upstream-port"] ?? 443);
const outBase = String(args.out ?? "/tmp/canada");

const logFile = `${outBase}.log`;
fs.writeFileSync(logFile, "");

function log(line: string): void {
  fs.appendFileSync(logFile, line + "\n");
  console.log(line);
}

let connId = 0;

const TLS_TYPES: Record<number, string> = {
  0x14: "CCS",
  0x15: "Alert",
  0x16: "Handshake",
  0x17: "AppData",
  0x18: "Heartbeat",
};

const HS_TYPES: Record<number, string> = {
  0x01: "ClientHello",
  0x02: "ServerHello",
  0x04: "NewSessionTicket",
  0x05: "EndOfEarlyData",
  0x06: "HelloRetryRequest",
  0x08: "EncryptedExtensions",
  0x0b: "Certificate",
  0x0d: "CertificateRequest",
  0x0f: "CertificateVerify",
  0x14: "Finished",
  0x18: "KeyUpdate",
  0x19: "CompressedCertificate",
  0x1a: "AppSettings(new)",
};

const ALERT_LEVELS: Record<number, string> = { 0x01: "warn", 0x02: "fatal" };

const ALERT_DESCS: Record<number, string> = {
  0: "close_notify",
  10: "unexpected_message",
  20: "bad_record_mac",
  22: "record_overflow",
  40: "handshake_failure",
  42: "bad_certificate",
  43: "unsupported_certificate",
  44: "certificate_revoked",
  45: "certificate_expired",
  46: "certificate_unknown",
  47: "illegal_parameter",
  48: "unknown_ca",
  49: "access_denied",
  50: "decode_error",
  51: "decrypt_error",
  70: "protocol_version",
  71: "insufficient_security",
  80: "internal_error",
  86: "inappropriate_fallback",
  90: "user_canceled",
  109: "missing_extension",
  110: "unsupported_extension",
  112: "unrecognized_name",
  113: "bad_certificate_status_response",
  115: "unknown_psk_identity",
  116: "certificate_required",
  120: "no_application_protocol",
  121: "ech_required",
};

function describeRecord(buf: Buffer, dir: "c2s" | "s2c", offset: number): string {
  if (buf.length < 5) return `${dir}@${offset}: short`;
  const type = buf[0];
  const ver = `${buf[1]}.${buf[2]}`;
  const len = buf.readUInt16BE(3);
  const tName = TLS_TYPES[type] ?? `0x${type.toString(16)}`;
  let detail = "";
  // Plaintext handshake (only for unencrypted records — usually first ClientHello/ServerHello)
  if (type === 0x16 && buf.length >= 6 && offset === 0) {
    const hsType = buf[5];
    const hsName = HS_TYPES[hsType] ?? `hs0x${hsType.toString(16)}`;
    detail = `  [plaintext ${hsName}]`;
  }
  // Plaintext alert (rare in TLS 1.3 — usually encrypted, but let's catch the unencrypted form)
  if (type === 0x15 && buf.length >= 7) {
    const level = ALERT_LEVELS[buf[5]] ?? `?lvl=${buf[5]}`;
    const desc = ALERT_DESCS[buf[6]] ?? `?desc=${buf[6]}`;
    detail = `  [PLAIN-ALERT ${level} ${desc}]`;
  }
  return `${dir}@${offset.toString().padStart(5)}: ${tName} ver=${ver} len=${len}${detail}`;
}

function processStream(
  buf: Buffer,
  dir: "c2s" | "s2c",
  baseOffset: number,
): number {
  let p = 0;
  while (p + 5 <= buf.length) {
    const len = buf.readUInt16BE(p + 3);
    if (p + 5 + len > buf.length) break;
    log(describeRecord(buf.slice(p, p + 5 + len), dir, baseOffset + p));
    p += 5 + len;
  }
  return p;
}

const server = net.createServer((client) => {
  const myId = ++connId;
  const c2sFile = `${outBase}.${myId}.c2s.bin`;
  const s2cFile = `${outBase}.${myId}.s2c.bin`;
  fs.writeFileSync(c2sFile, "");
  fs.writeFileSync(s2cFile, "");
  log(`[connect#${myId}] from ${client.remoteAddress}:${client.remotePort} → ${c2sFile} ${s2cFile}`);
  let bufC2S = Buffer.alloc(0);
  let bufS2C = Buffer.alloc(0);
  let upstream: net.Socket | null = null;
  let connectHandled = false;
  const pending: Buffer[] = [];
  let connectHost = upstreamHost;
  let connectPort = upstreamPort;
  let totalC2SOffset = 0;
  let totalS2COffset = 0;

  const setupUpstream = () => {
    upstream = net.connect(connectPort, connectHost, () => {
      log(`[upstream] ${connectHost}:${connectPort} connected`);
      for (const c of pending) upstream!.write(c);
      pending.length = 0;
    });
    upstream.on("data", (chunk) => {
      fs.appendFileSync(s2cFile, chunk);
      bufS2C = Buffer.concat([bufS2C, chunk]);
      const consumed = processStream(bufS2C, "s2c", totalS2COffset);
      totalS2COffset += consumed;
      bufS2C = bufS2C.slice(consumed);
      if (client.writable) client.write(chunk);
    });
    upstream.on("error", (e) => {
      log(`[upstream] error: ${e.message}`);
      client.destroy();
    });
    upstream.on("close", () => client.destroy());
  };

  client.on("data", (chunk) => {
    if (!connectHandled) {
      const firstByte = chunk[0];
      if (firstByte === 0x16) {
        connectHandled = true;
        setupUpstream();
      } else {
        const text = chunk.toString("ascii", 0, Math.min(2048, chunk.length));
        const eoh = text.indexOf("\r\n\r\n");
        if (eoh < 0) {
          pending.push(chunk);
          return;
        }
        const m = text.match(/^CONNECT\s+([^\s:]+):(\d+)\s+HTTP\/1\.\d/i);
        if (m) {
          connectHost = m[1];
          connectPort = Number(m[2]);
          log(`[CONNECT] ${connectHost}:${connectPort}`);
          client.write("HTTP/1.1 200 Connection established\r\n\r\n");
          connectHandled = true;
          chunk = chunk.slice(eoh + 4);
          setupUpstream();
          if (chunk.length === 0) return;
        } else {
          log(`[??] unknown protocol byte 0x${firstByte.toString(16)}`);
          client.destroy();
          return;
        }
      }
    }

    fs.appendFileSync(c2sFile, chunk);
    bufC2S = Buffer.concat([bufC2S, chunk]);
    const consumed = processStream(bufC2S, "c2s", totalC2SOffset);
    totalC2SOffset += consumed;
    bufC2S = bufC2S.slice(consumed);

    if (upstream && upstream.writable) {
      upstream.write(chunk);
    } else {
      pending.push(chunk);
    }
  });
  client.on("error", (e) => {
    log(`[client] error: ${e.message}`);
    upstream?.destroy();
  });
  client.on("close", () => {
    log(`[disconnect]`);
    upstream?.destroy();
  });
});

server.listen(port, "127.0.0.1", () => {
  log(`[listen] 127.0.0.1:${port} → ${upstreamHost}:${upstreamPort}`);
  log(`[log] ${logFile} (per-conn streams: ${outBase}.<id>.{c2s,s2c}.bin)`);
});
