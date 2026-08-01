/**
 * Tiny TLS-passthrough proxy: accepts incoming TCP connection from impit,
 * captures the first ~4KB of bytes (the ClientHello), then connects to
 * an upstream host and ferries bytes both directions. ClientHello is
 * dumped to disk for byte-level diff.
 *
 * Usage:
 *   npx tsx tools/tls-passthrough-capture.mts --port 18443 \
 *     --upstream-host www.canada.ca --upstream-port 443 \
 *     --out /tmp/our-ch.bin
 *
 * Then in another terminal:
 *   STEER_TLS_DIRECT_HOST=127.0.0.1 STEER_TLS_DIRECT_PORT=18443 \
 *     npx tsx tools/probe-canada.mts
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
const outFile = String(args.out ?? "/tmp/captured-ch.bin");

let captured = false;

const server = net.createServer((client) => {
  console.log(`[capture] client connected from ${client.remoteAddress}:${client.remotePort}`);
  let buffered = Buffer.alloc(0);
  let upstream: net.Socket | null = null;
  let chCaptured = false;
  let connectHandled = false;
  const pending: Buffer[] = [];
  let connectHost = upstreamHost;
  let connectPort = upstreamPort;

  client.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);

    // First handle protocol detection: TLS handshake records start with 0x16,
    // HTTP CONNECT method starts with ASCII "CONNECT". Anything else is
    // treated as direct passthrough.
    if (!connectHandled) {
      const firstByte = buffered[0];
      if (firstByte === 0x16) {
        // Direct TLS — connect to default upstream
        connectHandled = true;
        upstream = net.connect(upstreamPort, upstreamHost, () => {
          console.log(`[capture] direct TLS upstream connected: ${upstreamHost}:${upstreamPort}`);
          for (const c of pending) upstream!.write(c);
          pending.length = 0;
        });
        upstream.on("data", (c) => { if (client.writable) client.write(c); });
        upstream.on("error", (e) => { console.log(`[capture] upstream error: ${e.message}`); client.destroy(); });
        upstream.on("close", () => client.destroy());
      } else {
        // Try CONNECT
        const text = buffered.toString("ascii", 0, Math.min(2048, buffered.length));
        const eoh = text.indexOf("\r\n\r\n");
        if (eoh < 0) return; // wait for full headers
        const m = text.match(/^CONNECT\s+([^\s:]+):(\d+)\s+HTTP\/1\.\d/i);
        if (m) {
          connectHost = m[1];
          connectPort = Number(m[2]);
          console.log(`[capture] CONNECT ${connectHost}:${connectPort}`);
          client.write("HTTP/1.1 200 Connection established\r\n\r\n");
          connectHandled = true;
          buffered = buffered.slice(eoh + 4);
          upstream = net.connect(connectPort, connectHost, () => {
            console.log(`[capture] upstream connected: ${connectHost}:${connectPort}`);
            for (const c of pending) upstream!.write(c);
            pending.length = 0;
          });
          upstream.on("data", (c) => { if (client.writable) client.write(c); });
          upstream.on("error", (e) => { console.log(`[capture] upstream error: ${e.message}`); client.destroy(); });
          upstream.on("close", () => client.destroy());
        } else {
          console.log(`[capture] unknown protocol, first byte 0x${firstByte.toString(16)}, dropping`);
          client.destroy();
          return;
        }
      }
    }

    // Capture the first complete TLS record (ClientHello).
    // CRITICAL: do NOT forward bytes upstream until we have either captured
    // the full record or determined buffered already exceeds the record
    // length, otherwise the partial first chunk gets lost.
    if (!chCaptured && buffered.length >= 5 && buffered[0] === 0x16) {
      const recordLength = buffered.readUInt16BE(3);
      if (buffered.length >= recordLength + 5) {
        const ch = buffered.slice(0, recordLength + 5);
        fs.writeFileSync(outFile, ch);
        console.log(`[capture] wrote ${ch.length} bytes of ClientHello to ${outFile}`);
        chCaptured = true;
        captured = true;
      } else {
        // Need more data; don't forward yet.
        return;
      }
    }

    // Forward to upstream
    if (upstream && upstream.writable && buffered.length > 0) {
      upstream.write(buffered);
      buffered = Buffer.alloc(0);
    } else if (buffered.length > 0) {
      pending.push(buffered);
      buffered = Buffer.alloc(0);
    }
  });
  client.on("error", (e) => { console.log(`[capture] client error: ${e.message}`); upstream?.destroy(); });
  client.on("close", () => upstream?.destroy());
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[capture] listening on 127.0.0.1:${port} → ${upstreamHost}:${upstreamPort}, dumping to ${outFile}`);
});

// Auto-shutdown after first capture + 2s grace
setInterval(() => {
  if (captured) {
    setTimeout(() => {
      console.log("[capture] done — shutting down");
      server.close();
      process.exit(0);
    }, 2000).unref();
  }
}, 500).unref();
