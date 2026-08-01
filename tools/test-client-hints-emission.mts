/**
 * Bypass the HTTPS-only Accept-CH negotiation (not the code under test)
 * and prove that headers.ts correctly emits Sec-CH-* hints when the jar
 * has them recorded for the origin.
 */
import http from "node:http";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const captured: any = {};
const server = http.createServer((req, res) => {
  captured.headers = req.headers;
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("ok");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const addr = server.address() as any;
const base = `http://127.0.0.1:${addr.port}`;

const profile = getDefaultProfile();
const jar = new CookieJar();

// Inject the client hints directly — simulates having already received
// Accept-CH from this origin via HTTPS. Tests the emission path.
(jar as any).clientHints = {
  [base]: [
    "sec-ch-ua-full-version",
    "sec-ch-ua-full-version-list",
    "sec-ch-ua-arch",
    "sec-ch-ua-bitness",
    "sec-ch-ua-platform-version",
    "sec-ch-ua-model",
    "sec-ch-device-memory",
    "sec-ch-dpr",
    "sec-ch-viewport-width",
  ],
};

await chromeFetch(`${base}/`, { profile, cookieJar: jar, timeout: 10_000 });
server.close();

const ch = Object.keys(captured.headers).filter(k => /^sec-ch-/i.test(k)).sort();
console.log(`Sec-CH-* headers (${ch.length}):`);
for (const k of ch) console.log(`  ${k}: ${captured.headers[k]}`);
process.exit(0);
