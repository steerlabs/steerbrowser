/**
 * Local HTTP server that echoes back the request headers it receives,
 * so we can see exactly what chromeFetch sends without depending on
 * the remote's response.
 */
import http from "node:http";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

let captured: any = null;
const server = http.createServer((req, res) => {
  captured = { method: req.method, url: req.url, headers: req.rawHeaders };
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<html></html>");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const addr = server.address() as any;
const url = `http://127.0.0.1:${addr.port}/search?find_desc=pizza&find_loc=San+Francisco`;

const profile = getDefaultProfile();
const jar = new CookieJar();
await chromeFetch(url, { profile, cookieJar: jar, timeout: 15000, referrer: "http://127.0.0.1:" + addr.port + "/sf" });
server.close();
console.log("Our chromeFetch headers:");
if (captured) {
  for (let i = 0; i < captured.headers.length; i += 2) {
    const k = captured.headers[i], v = captured.headers[i+1];
    console.log(`  ${k}: ${String(v).length > 80 ? v.slice(0, 80) + "..." : v}`);
  }
}
process.exit(0);
