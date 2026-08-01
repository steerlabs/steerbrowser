/**
 * Verify an agent can drive an Algolia DocSearch-style flow (click trigger ->
 * type into modal input -> read back). Many doc sites (react.dev, nodejs.org,
 * bbc) expose only a search *trigger button* on the page; the real text input
 * is mounted into a modal/portal after the trigger is activated. A single-shot
 * fill on the trigger can't work by design; this exercises the human flow.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2] ?? "https://react.dev/";
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  const ev = async (e: string) => (await rt.evaluate(e, { includeObservation: false })).value;
  try {
    await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });

    // Algolia DocSearch exposes stable class hooks: the trigger is
    // .DocSearch-Button and the modal field is .DocSearch-Input. These are not
    // volatile React useId selectors, so they survive re-renders.
    const hasButton = await ev(`return !!document.querySelector('.DocSearch-Button');`);
    console.log("DocSearch-Button present:", hasButton);
    if (!hasButton) { console.log("RESULT: not a DocSearch site"); return; }

    await rt.actBatch([{ type: "click", selector: ".DocSearch-Button" }], { skipExtraction: true });
    await new Promise((r) => setTimeout(r, 600));

    const inputAppeared = await ev(`return !!document.querySelector('.DocSearch-Input');`);
    console.log("DocSearch-Input appeared:", inputAppeared);
    if (!inputAppeared) { console.log("RESULT: modal input did not mount after click"); return; }

    await rt.actBatch([{ type: "fill", selector: ".DocSearch-Input", value: "useEffect" }], { skipExtraction: true });
    const readBack = await ev(`const el=document.querySelector('.DocSearch-Input'); return el? (el.value ?? el.textContent ?? null) : null;`);
    console.log("readBack:", JSON.stringify(readBack));
    console.log(`RESULT: ${readBack === "useEffect" ? "PASS - agent drove search modal" : "investigate: " + JSON.stringify(readBack)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
