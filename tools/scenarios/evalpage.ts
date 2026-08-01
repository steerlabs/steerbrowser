/**
 * Load a URL and evaluate a JS file's contents in the page, printing the
 * returned value as JSON. Usage:
 *   npx tsx tools/scenarios/evalpage.ts <url> <evalFile.js>
 */
import { readFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const file = process.argv[3];
  const timeoutMs = process.argv[4] ? Number(process.argv[4]) : undefined;
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const expr = readFileSync(file, "utf8");
  const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs });
  console.log(JSON.stringify(r.value, null, 1));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
