#!/usr/bin/env tsx
/**
 * Cold-run JA4 + Akamai H/2 verification for Chrome 147 parity.
 *
 * Each iteration instantiates a FRESH Impit client so there is no
 * TLS session ticket / PSK resumption across runs — matches the
 * first-visit handshake conditions under which the Chrome 147 oracle
 * JA4 was captured against tls.peet.ws.
 *
 * Run:  npx tsx tools/detector/probe-ja4-147-check.mts
 *
 * Exits non-zero if any of the 3 runs fails either target.
 */
const TARGET_JA4 = "t13d1516h2_8daaf6152771_d8a2da3f94cd";
const TARGET_H2  = "1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p";

async function probe(label: string) {
  // Dynamic import so every call gets a fresh module-scope state from the
  // host perspective — more importantly, each `new Impit(...)` call
  // constructs a brand-new reqwest client (fresh TLS session cache).
  const mod: any = await import("impit");
  const Impit = mod.Impit ?? mod.default?.Impit;
  const client = new Impit({ browser: "chrome" });
  const res: any = await client.fetch("https://tls.peet.ws/api/all", {
    method: "GET",
    redirect: "follow",
  });
  const buf = await res.arrayBuffer();
  const text = new TextDecoder().decode(buf);
  const j: any = JSON.parse(text);
  const ja4 = j.tls?.ja4 ?? "";
  const ja4_r = j.tls?.ja4_r ?? "";
  const h2 = j.http2?.akamai_fingerprint ?? "";
  const ja4match = ja4 === TARGET_JA4 ? "MATCH" : "DIFF";
  const h2match  = h2 === TARGET_H2 ? "MATCH" : "DIFF";
  console.log(`[${label}] JA4:   ${ja4} [${ja4match}]`);
  console.log(`[${label}] JA4_r: ${ja4_r}`);
  console.log(`[${label}] H2:    ${h2} [${h2match}]`);
  return { ja4, ja4_r, h2, ja4match, h2match };
}

const runs = [];
for (let i = 0; i < 3; i++) {
  runs.push(await probe(`run${i + 1}`));
}
console.log("\n--- target ---");
console.log(`Target JA4: ${TARGET_JA4}`);
console.log(`Target H2:  ${TARGET_H2}`);
console.log("--- results ---");
let allMatch = true;
for (let i = 0; i < runs.length; i++) {
  const r = runs[i];
  const ok = r.ja4match === "MATCH" && r.h2match === "MATCH";
  allMatch = allMatch && ok;
  console.log(`run${i + 1}: JA4=${r.ja4match} H2=${r.h2match}`);
}
if (!allMatch) process.exit(1);
