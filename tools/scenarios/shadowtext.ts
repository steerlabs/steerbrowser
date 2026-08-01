import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url =
    process.argv[2] ??
    "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map";
  const rt = new NativeRuntime(baseUrl, {});
  const t0 = Date.now();
  const r = await rt.load({
    html: "",
    url,
    profile: { id: "x", userAgent: "Mozilla/5.0" } as unknown as FingerprintProfile,
    timeout: 45000,
    scriptTimeout: 0,
  });
  const rr = r as unknown as Record<string, unknown>;
  const full = String(rr.text ?? "");
  const interactables = (rr.interactables as unknown[]) ?? [];
  const links = (rr.links as unknown[]) ?? [];
  console.log(
    "loaded ms=",
    Date.now() - t0,
    "title=",
    JSON.stringify(rr.title ?? ""),
    "textLen=",
    full.length,
    "interactables=",
    interactables.length,
    "links=",
    links.length,
  );
  for (const needle of ["=>", "console.log", "[2, 8, 18, 32]", "callbackFn", "new_array"]) {
    console.log(`  contains ${JSON.stringify(needle)}:`, full.includes(needle));
  }
  const idx = full.indexOf("=>");
  if (idx >= 0) console.log("snippet:", JSON.stringify(full.slice(Math.max(0, idx - 60), idx + 40)));
  const tClose = Date.now();
  await rt.close();
  console.log("close ms=", Date.now() - tClose);
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
