/**
 * Local HTTP receiver for Chrome extension plv2 captures.
 *
 * Run:
 *   npx tsx tools/plv2-capture-receiver.mts
 *
 * Listens on 127.0.0.1:9988. Writes every incoming capture to
 * /tmp/chrome-plv2-capture.json (latest wins) and also appends a timestamped
 * copy to /tmp/chrome-plv2-captures/<timestamp>.json for history.
 *
 * With this running the user only needs to:
 *   1. Load the extension unpacked (once).
 *   2. Visit https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco
 *
 * Everything else is automatic — the capture is POSTed here in real time,
 * and the compare tool picks it up for byte-level diffing.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 9988;
const LATEST = "/tmp/chrome-plv2-capture.json";
const ARCHIVE = "/tmp/chrome-plv2-captures";

if (!fs.existsSync(ARCHIVE)) fs.mkdirSync(ARCHIVE, { recursive: true });

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    });
    res.end();
    return;
  }
  if (req.method !== "POST" || !req.url?.includes("/plv2-capture")) {
    res.writeHead(404, { "Access-Control-Allow-Origin": "*" });
    res.end("Not found");
    return;
  }

  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    try {
      const parsed = JSON.parse(body);
      const event = parsed.event ?? "unknown";
      const frame = parsed.frame ?? "unknown";
      const dump = parsed.dump ?? {};
      const allocs = dump.allocs?.length ?? 0;
      const buffers =
        (dump.snapshotAtPreNav?.length ?? 0) ||
        (dump.snapshotAtSend?.length ?? 0) ||
        (dump.snapshotAtCallback?.length ?? 0) ||
        (dump.liveSnapshot?.length ?? 0);
      const plv2Len = dump.captured?.plv2?.length ?? null;
      const postBodyLen = dump.postBody?.length ?? null;
      const postHeadersCount = Array.isArray(dump.postHeaders) ? dump.postHeaders.length : null;
      const postTransport = dump.postTransport ?? null;
      console.log(
        `[${ts}] event=${event} frame=${frame} allocs=${allocs} ` +
        `nonEmptyBuffers=${buffers} plv2Len=${plv2Len} ` +
        `postBodyLen=${postBodyLen} postHeaders=${postHeadersCount} ` +
        `postTransport=${postTransport}`,
      );
      fs.writeFileSync(LATEST, body);
      fs.writeFileSync(path.join(ARCHIVE, `${ts}-${event}-${frame}.json`), body);
    } catch (err) {
      console.log(`[${ts}] malformed body (${(err as Error).message})`);
      fs.writeFileSync(path.join(ARCHIVE, `${ts}-malformed.txt`), body);
    }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ ok: true }));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`plv2 capture receiver listening on http://127.0.0.1:${PORT}/plv2-capture`);
  console.log(`latest → ${LATEST}`);
  console.log(`archive → ${ARCHIVE}/`);
  console.log("waiting for captures from the extension...");
});
