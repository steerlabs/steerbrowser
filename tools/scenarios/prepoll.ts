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
  console.log("loaded ms=", Date.now() - t0, "url=", (r as Record<string, unknown>)?.url ?? "?");
  const expr =
    'return JSON.stringify({pre: document.querySelectorAll("pre").length, codeExample: document.querySelectorAll("div.code-example").length, arrow: (document.body.textContent||"").includes("=>")});';
  for (let i = 0; i < 12; i++) {
    const ev = await rt.evaluate(expr, { includeObservation: false });
    console.log("t+" + (Date.now() - t0) + "ms", ev.value);
    await new Promise((res) => setTimeout(res, 1500));
  }
  await rt.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
