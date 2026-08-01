/**
 * Drive real Google Chrome 147 at tls.peet.ws/api/all and extract its
 * full TLS ClientHello + raw extension order. Compare to our stack's
 * peetprint to find the divergence Cloudflare flags on doordash.com.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const profileDir = `/tmp/chrome-peet-${Date.now()}`;
const html = await new Promise<string>((resolve, reject) => {
  const proc = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--headless=new",
    "--dump-dom",
    "https://tls.peet.ws/api/all",
  ]);
  let out = "";
  proc.stdout.on("data", (d) => (out += d.toString()));
  proc.on("close", (code) => code === 0 ? resolve(out) : reject(new Error(`exit ${code}`)));
});

// strip <html><body><pre> ... </pre></body></html>
const m = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
const json = m ? m[1] : html;
writeFileSync("/tmp/peet-real-chrome.json", json);

try {
  const data = JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  console.log("=== Real Chrome 147 TLS fingerprint ===");
  console.log(`ja3: ${data.tls?.ja3 ?? "(none)"}`);
  console.log(`ja3_hash: ${data.tls?.ja3_hash}`);
  console.log(`ja4: ${data.tls?.ja4}`);
  console.log(`peetprint: ${data.tls?.peetprint}`);
  console.log(`peetprint_hash: ${data.tls?.peetprint_hash}`);
  console.log();
  console.log("--- TLS extensions (raw order, with body lengths) ---");
  const exts = data.tls?.extensions ?? [];
  for (const ext of exts) {
    console.log(`  ${ext.name ?? "(unknown)"}  type=${ext.type}  data="${(ext.data ?? "").slice(0, 80)}"`);
  }
  console.log();
  console.log(`--- HTTP/2 frames seen ---`);
  const h2 = data.http2;
  if (h2) {
    console.log(`akamai_fingerprint: ${h2.akamai_fingerprint}`);
    console.log(`akamai_fingerprint_hash: ${h2.akamai_fingerprint_hash}`);
    console.log(`sent_frames: ${JSON.stringify(h2.sent_frames?.slice(0, 5), null, 2)}`);
  }
} catch (err: any) {
  console.error("Failed to parse JSON:", err.message);
  console.log("Raw response (first 1000 chars):");
  console.log(json.slice(0, 1000));
}
process.exit(0);
