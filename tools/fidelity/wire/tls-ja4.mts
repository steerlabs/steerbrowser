#!/usr/bin/env tsx
/**
 * TLS ClientHello JA3 / JA4 fidelity audit.
 *
 * Captures Chrome 146's ClientHello (via opensteer) and compares to our
 * engine's (via impit/tlsFetch) against tls.peet.ws.
 *
 * Run:
 *   npx tsx tools/fidelity/wire/tls-ja4.mts --capture     # save Chrome reference
 *   npx tsx tools/fidelity/wire/tls-ja4.mts               # diff Steer vs reference
 */

import { argv, exit } from "node:process";
import {
  loadReference,
  referenceExists,
  saveReference,
} from "../_shared/reference-store.mts";
import { withSession } from "../_shared/opensteer.mts";

const TLS_ENDPOINT = "https://tls.peet.ws/api/all";
const REFERENCE_REL = "wire/tls-ja4.json";

interface TlsInfo {
  userAgent: string;
  ja3?: string;
  ja3_hash?: string;
  ja4?: string;
  ja4_r?: string;
  akamai_fingerprint?: string;
  http_version?: string;
  tls?: any;
  http2?: any;
  http1?: any;
}

function extractTlsInfo(raw: any): TlsInfo | null {
  if (!raw || typeof raw !== "object") return null;
  return {
    userAgent: String(raw.user_agent ?? raw.userAgent ?? ""),
    ja3: raw.tls?.ja3 ?? raw.ja3 ?? undefined,
    ja3_hash: raw.tls?.ja3_hash ?? raw.ja3_hash ?? undefined,
    ja4: raw.tls?.ja4 ?? raw.ja4 ?? undefined,
    ja4_r: raw.tls?.ja4_r ?? raw.ja4_r ?? undefined,
    akamai_fingerprint: raw.http2?.akamai_fingerprint ?? raw.akamai_fingerprint ?? undefined,
    http_version: raw.http_version ?? undefined,
    tls: raw.tls,
    http2: raw.http2,
    http1: raw.http1,
  };
}

async function captureChrome(): Promise<{ info: TlsInfo; raw: any }> {
  return await withSession(async (session) => {
    // Navigate the browser to the TLS endpoint so the real Chrome TLS stack
    // is exercised (opensteer's `fetch` command uses Node's http stack).
    session.goto(TLS_ENDPOINT);
    const text = session.eval<string>("return document.body.innerText;");
    const json = JSON.parse(String(text ?? "{}"));
    const info = extractTlsInfo(json);
    if (!info) {
      throw new Error(`Unexpected TLS response shape: ${JSON.stringify(json).slice(0, 200)}`);
    }
    saveReference(REFERENCE_REL, { info, raw: json }, {
      chromeUserAgent: info.userAgent,
      notes: "Chrome 146 TLS ClientHello + H2 fingerprint from tls.peet.ws.",
    });
    return { info, raw: json };
  });
}

async function captureSteer(): Promise<TlsInfo> {
  // Dynamic import avoids the .mts-as-.ts syntax confusion above.
  const { tlsFetch } = await import(new URL("../../../src/browser/tls-fetch.js", import.meta.url).href);
  const response = await tlsFetch(TLS_ENDPOINT, {
    method: "GET",
    redirect: "follow",
  });
  const json = await response.json();
  const info = extractTlsInfo(json);
  if (!info) {
    throw new Error(`Unexpected TLS response from Steer: ${JSON.stringify(json).slice(0, 200)}`);
  }
  return info;
}

function compare(chrome: TlsInfo, steer: TlsInfo): { key: string; chrome: string; steer: string }[] {
  const keys: (keyof TlsInfo)[] = ["ja3", "ja3_hash", "ja4", "ja4_r", "akamai_fingerprint", "http_version"];
  const diffs: { key: string; chrome: string; steer: string }[] = [];
  for (const key of keys) {
    const c = String(chrome[key] ?? "");
    const s = String(steer[key] ?? "");
    if (c !== s) {
      diffs.push({ key: String(key), chrome: c, steer: s });
    }
  }
  return diffs;
}

function summarize(info: TlsInfo, label: string): string {
  return `
== ${label} ==
  UA:                   ${info.userAgent.slice(0, 120)}
  JA3:                  ${info.ja3 ?? "—"}
  JA3 hash:             ${info.ja3_hash ?? "—"}
  JA4:                  ${info.ja4 ?? "—"}
  JA4_r:                ${info.ja4_r ?? "—"}
  Akamai H2:            ${info.akamai_fingerprint ?? "—"}
  HTTP version:         ${info.http_version ?? "—"}
`;
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const { info } = await captureChrome();
    console.log("Saved Chrome TLS reference.");
    console.log(summarize(info, "Chrome 146 Reference"));
    return;
  }
  if (!referenceExists(REFERENCE_REL)) {
    console.log(`No reference — run with --capture first.`);
    exit(2);
  }
  const snapshot = loadReference<{ info: TlsInfo; raw: any }>(REFERENCE_REL)!;
  const chrome = snapshot.value.info;
  const steer = await captureSteer();
  console.log(summarize(chrome, "Chrome 146 (reference)"));
  console.log(summarize(steer, "Steer"));
  const diffs = compare(chrome, steer);
  if (diffs.length === 0) {
    console.log("MATCH — TLS fingerprint matches Chrome.");
    return;
  }
  console.log("MISMATCHES:");
  for (const d of diffs) {
    console.log(`  [${d.key}]`);
    console.log(`    Chrome: ${d.chrome}`);
    console.log(`    Steer:  ${d.steer}`);
  }
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
