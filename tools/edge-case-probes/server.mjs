// Tiny HTTP+WS server that hosts the edge-case fixture + a couple of API
// endpoints (echo, SSE, WebSocket) so the probe can exercise fetch/XHR/WS/SSE
// against a real local origin.
//
// Usage: node tools/edge-case-probes/server.mjs <port>

import { createServer as createHttpServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import * as net from "node:net";

const port = Number(process.argv[2] ?? 0);
const root = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(root, "fixture.html");

function handleHttp(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/" || url.pathname === "/fixture.html") {
    const html = readFileSync(fixturePath, "utf8");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(html);
    return;
  }
  if (url.pathname === "/api/echo") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`echo(${url.searchParams.toString()})`);
    return;
  }
  if (url.pathname === "/api/sse") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "connection": "keep-alive",
    });
    res.write("data: hello\n\n");
    setTimeout(() => {
      try { res.end(); } catch {}
    }, 500);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
}

const server = createHttpServer(handleHttp);

// Hand-rolled WebSocket echo (no deps). Just enough for the probe to verify
// the engine actually completes a WS handshake and exchanges one frame.
server.on("upgrade", (req, socket) => {
  if (new URL(req.url, `http://${req.headers.host}`).pathname !== "/ws") {
    socket.destroy();
    return;
  }
  const key = req.headers["sec-websocket-key"];
  if (!key) { socket.destroy(); return; }
  const accept = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n` +
    "\r\n",
  );
  // On any incoming frame, echo it back. Strip masking, send unmasked text.
  socket.on("data", (buf) => {
    if (buf.length < 2) return;
    const opcode = buf[0] & 0x0f;
    if (opcode === 0x8) { // close
      socket.end();
      return;
    }
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) { len = buf.readUInt16BE(2); offset = 4; }
    else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); offset = 10; }
    if (masked) {
      const mask = buf.subarray(offset, offset + 4);
      offset += 4;
      const data = buf.subarray(offset, offset + len);
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = data[i] ^ mask[i % 4];
      const reply = Buffer.alloc(2 + len);
      reply[0] = 0x81; // FIN + text
      reply[1] = len;
      out.copy(reply, 2);
      socket.write(reply);
    }
  });
});

server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  process.stdout.write(`PORT=${addr.port}\n`);
});
