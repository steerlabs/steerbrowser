import { writeFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const out = process.argv[3] ?? "/tmp/shot.png";
  const fullPage = process.argv.includes("--full");
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const sessionId = (rt as unknown as { sessionId: string }).sessionId;
  const resp = await fetch(new URL("/sabp", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: fullPage ? "page.visual" : "computer.screenshot", params: { sessionId, fullPage } }),
  });
  const json = await resp.json() as { result?: { data?: string; visual?: unknown } };
  const data = json.result?.data;
  if (typeof data === "string") {
    writeFileSync(out, Buffer.from(data, "base64"));
    console.log("wrote", out, Buffer.from(data, "base64").length, "bytes");
  } else {
    console.log(JSON.stringify(json.result ?? json, null, 2).slice(0, 2000));
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
