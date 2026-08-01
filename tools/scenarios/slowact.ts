/**
 * Reproduce slow-act: does giving a SPA time + running pre-scroll evals (like
 * agentwalk does) make the subsequent scroll+observe pathologically slow?
 * Prints DOM node count before/after the settle window to see if the page
 * grew under us.
 * Usage: npx tsx tools/scenarios/slowact.ts <url>
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const ev = async (rt: NativeRuntime, expr: string) => {
  try { return (await rt.evaluate(expr, { includeObservation: false, timeoutMs: 15000 })).value; }
  catch (e) { return { __err: e instanceof Error ? e.message : String(e) }; }
};

async function main() {
  const url = process.argv[2];
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  const t0 = Date.now();
  await rt.load({ html: "", url, profile: PROFILE, timeout: 120_000, scriptTimeout: 0 });
  console.log(`loadMs=${Date.now() - t0}`);

  const nodes0 = await ev(rt, "return document.querySelectorAll('*').length");
  // mirror agentwalk preamble
  await ev(rt, "return location.href");
  await ev(rt, "return (document.body? document.body.innerText: '').slice(0,4000)");
  const t1 = Date.now();
  await ev(rt, "const t=performance.now(); void getComputedStyle(document.body).color; return Math.round(performance.now()-t)");
  console.log(`gcsEvalMs=${Date.now() - t1}`);
  const nodes1 = await ev(rt, "return document.querySelectorAll('*').length");

  // now the scroll+observe (the agentwalk slow step)
  const t2 = Date.now();
  await rt.actBatch([{ type: "scroll", y: 800, amount: 800, coordinateOrigin: "viewport" }], {});
  const actMs = Date.now() - t2;

  const nodes2 = await ev(rt, "return document.querySelectorAll('*').length");
  console.log(`nodes: load=${nodes0} afterPreamble=${nodes1} afterScroll=${nodes2} | scrollActMs=${actMs}`);

  // second scroll to see if it's a one-time settle or persistent
  const t3 = Date.now();
  await rt.actBatch([{ type: "scroll", y: 1600, amount: 800, coordinateOrigin: "viewport" }], {});
  console.log(`scroll2ActMs=${Date.now() - t3}`);
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
