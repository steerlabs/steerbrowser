/**
 * Chrome 147 wire-layer capture (Round D4 Phase 6).
 *
 * Drives the pinned real Chrome 147 oracle (`oracle-chrome.mts`) to
 * https://tls.peet.ws/api/all, scrapes the JSON body, and dumps TLS +
 * HTTP/2 fingerprints. Run alongside the captured Chrome 146 reference
 * at reference/chrome-146-macos/wire/tls-ja4.json to produce a delta.
 *
 * Writes:
 *   /tmp/detector-wire-147.json — full response
 *
 * Usage:
 *   tsx tools/detector/probe-chrome147-wire.mts
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { launchOracle } from "./oracle-chrome.mts";

mkdirSync("/tmp", { recursive: true });
const TLS_ENDPOINT = "https://tls.peet.ws/api/all";
const OUT = "/tmp/detector-wire-147.json";

async function main() {
  const oracle = await launchOracle();
  try {
    await oracle.navigate(TLS_ENDPOINT);
    const { value } = await oracle.eval<string>("document.body.innerText", false);
    let parsed: any = null;
    try {
      parsed = JSON.parse(String(value));
    } catch (e: any) {
      parsed = { error: `parse failed: ${e?.message ?? e}`, raw: String(value).slice(0, 500) };
    }
    writeFileSync(OUT, JSON.stringify(parsed, null, 2), "utf8");
    console.log(`wrote ${OUT}`);
    const tls = parsed?.tls ?? {};
    const h2 = parsed?.http2 ?? {};
    console.log(`\nUA      : ${parsed?.user_agent ?? "?"}`);
    console.log(`JA3     : ${tls?.ja3 ?? "?"}`);
    console.log(`JA3 hash: ${tls?.ja3_hash ?? "?"}`);
    console.log(`JA4     : ${tls?.ja4 ?? "?"}`);
    console.log(`JA4_r   : ${tls?.ja4_r ?? "?"}`);
    console.log(`Akamai  : ${h2?.akamai_fingerprint ?? "?"}`);
    console.log(`peetprint: ${tls?.peetprint ?? "?"}`);
  } finally {
    await oracle.close();
  }
}

await main();
