#!/usr/bin/env node
/**
 * Local proxy bridge for steerbrowser development.
 * Routes requests through residential proxies for testing.
 *
 * Usage: node tools/proxy-bridge.mjs
 * Then set PROXY_BRIDGE_URL=http://localhost:8788 in .dev.vars
 */
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

// Load proxy config from .dev.vars or environment
// Proxy credentials MUST be set via environment variables or .dev.vars.
// No defaults — running without credentials will fail with a clear error.
const PROXY = {
  host: process.env.PROXY_HOST,
  port: parseInt(process.env.PROXY_PORT || "0", 10),
  username: process.env.PROXY_USERNAME,
  password: process.env.PROXY_PASSWORD,
};

if (!PROXY.host || !PROXY.port || !PROXY.username || !PROXY.password) {
  console.error("Missing required proxy environment variables: PROXY_HOST, PROXY_PORT, PROXY_USERNAME, PROXY_PASSWORD");
  console.error("Set them in .dev.vars or export them before running this script.");
  process.exit(1);
}

const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || "8788", 10);

const server = http.createServer(async (req, res) => {
  // Expects POST with JSON body: { url, method, headers }
  if (req.method !== "POST") {
    res.writeHead(405);
    res.end(JSON.stringify({ error: "POST only" }));
    return;
  }

  let body = "";
  for await (const chunk of req) body += chunk;

  let request;
  try {
    request = JSON.parse(body);
  } catch {
    res.writeHead(400);
    res.end(JSON.stringify({ error: "Invalid JSON" }));
    return;
  }

  const { url, method = "GET", headers = {}, body: requestBody } = request;
  if (!url) {
    res.writeHead(400);
    res.end(JSON.stringify({ error: "Missing url" }));
    return;
  }

  const target = new URL(url);
  const isHttps = target.protocol === "https:";
  const targetPort = target.port || (isHttps ? 443 : 80);
  const auth = Buffer.from(`${PROXY.username}:${PROXY.password}`).toString("base64");

  try {
    if (isHttps) {
      // CONNECT tunnel
      const connectReq = http.request({
        host: PROXY.host,
        port: PROXY.port,
        method: "CONNECT",
        path: `${target.hostname}:${targetPort}`,
        headers: {
          "Proxy-Authorization": `Basic ${auth}`,
          Host: `${target.hostname}:${targetPort}`,
        },
      });

      connectReq.on("connect", (connectRes, socket) => {
        if (connectRes.statusCode !== 200) {
          res.writeHead(502);
          res.end(JSON.stringify({ error: `CONNECT failed: ${connectRes.statusCode}` }));
          socket.destroy();
          return;
        }

        const httpsReq = https.request(
          {
            hostname: target.hostname,
            port: targetPort,
            path: target.pathname + target.search,
            method,
            headers: { ...headers, Host: target.hostname },
            socket,
            agent: false,
          },
          (httpsRes) => {
            const responseHeaders = {};
            for (const [key, value] of Object.entries(httpsRes.headers)) {
              if (value !== undefined) {
                responseHeaders[key] = Array.isArray(value) ? value.join(", ") : value;
              }
            }

            const chunks = [];
            httpsRes.on("data", (chunk) => chunks.push(chunk));
            httpsRes.on("end", () => {
              const responseBody = Buffer.concat(chunks);
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  status: httpsRes.statusCode,
                  statusText: httpsRes.statusMessage,
                  headers: responseHeaders,
                  body: responseBody.toString("base64"),
                  bodyEncoding: "base64",
                }),
              );
            });
          },
        );

        httpsReq.on("error", (err) => {
          res.writeHead(502);
          res.end(JSON.stringify({ error: `HTTPS request failed: ${err.message}` }));
        });
        if (requestBody && method !== "GET" && method !== "HEAD") {
          httpsReq.write(requestBody);
        }
        httpsReq.end();
      });

      connectReq.on("error", (err) => {
        res.writeHead(502);
        res.end(JSON.stringify({ error: `CONNECT failed: ${err.message}` }));
      });

      connectReq.setTimeout(30000, () => {
        connectReq.destroy();
        res.writeHead(504);
        res.end(JSON.stringify({ error: "Proxy timeout" }));
      });

      connectReq.end();
    } else {
      // Forward proxy for HTTP
      const proxyReq = http.request(
        {
          host: PROXY.host,
          port: PROXY.port,
          method,
          path: url,
          headers: {
            ...headers,
            Host: target.hostname,
            "Proxy-Authorization": `Basic ${auth}`,
          },
        },
        (proxyRes) => {
          const responseHeaders = {};
          for (const [key, value] of Object.entries(proxyRes.headers)) {
            if (value !== undefined) {
              responseHeaders[key] = Array.isArray(value) ? value.join(", ") : value;
            }
          }

          const chunks = [];
          proxyRes.on("data", (chunk) => chunks.push(chunk));
          proxyRes.on("end", () => {
            const responseBody = Buffer.concat(chunks);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                status: proxyRes.statusCode,
                statusText: proxyRes.statusMessage,
                headers: responseHeaders,
                body: responseBody.toString("base64"),
                bodyEncoding: "base64",
              }),
            );
          });
        },
      );

      proxyReq.on("error", (err) => {
        res.writeHead(502);
        res.end(JSON.stringify({ error: `Proxy request failed: ${err.message}` }));
      });

      if (requestBody && method !== "GET" && method !== "HEAD") {
        proxyReq.write(requestBody);
      }
      proxyReq.end();
    }
  } catch (err) {
    res.writeHead(500);
    res.end(JSON.stringify({ error: err.message }));
  }
});

server.listen(BRIDGE_PORT, () => {
  console.log(`Proxy bridge listening on http://localhost:${BRIDGE_PORT}`);
  console.log(`Proxy: ${PROXY.host}:${PROXY.port} (${PROXY.username})`);
});
