import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

interface N { sel: string; tag: string; x: number; y: number; w: number; h: number; vis: boolean; act: boolean; }

async function main() {
  const url = process.argv[2];
  const maxY = Number(process.argv[3] ?? "1000");
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const sessionId = (rt as unknown as { sessionId: string }).sessionId;
  const resp = await fetch(new URL("/sabp", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "debug.layoutTree", params: { sessionId } }),
  });
  const json = await resp.json() as { result?: { nodes?: N[] } };
  const nodes = json.result?.nodes ?? [];
  console.log(`total layout nodes: ${nodes.length}`);
  // Top-region nodes, sorted by y then by height desc, only sizable.
  const top = nodes.filter((n) => n.y < maxY && n.w > 30 && n.h > 20).sort((a, b) => a.y - b.y || b.h - a.h);
  for (const n of top.slice(0, 70)) {
    console.log(`[${String(n.x).padStart(4)},${String(n.y).padStart(4)} ${String(n.w).padStart(4)}x${String(n.h).padStart(4)}] ${n.tag} ${n.sel}${n.vis ? "" : " (hidden)"}`);
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
