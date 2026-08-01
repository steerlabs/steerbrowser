/**
 * Viewport-only screenshot probe — loads a URL and captures the top viewport
 * (fullPage:false) so we can inspect above-the-fold layout (e.g. sticky headers).
 */
import { writeFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const out = process.argv[3] ?? "/tmp/shotvp.png";
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const sessionId = (rt as unknown as { sessionId: string }).sessionId;
  const resp = await fetch(new URL("/sabp", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "page.visual", params: { sessionId, fullPage: false } }),
  });
  const json = await resp.json() as { result?: { visual?: { png?: string; data?: string; height?: number; width?: number } } };
  const v = json.result?.visual;
  const data = v?.png ?? v?.data;
  if (typeof data === "string") {
    const buf = Buffer.from(data, "base64");
    writeFileSync(out, buf);
    console.log("SHOT", out, buf.length, "bytes", `${v?.width}x${v?.height}`);
  } else {
    console.log("SHOT_NONE", JSON.stringify(json.result ?? json).slice(0, 400));
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
