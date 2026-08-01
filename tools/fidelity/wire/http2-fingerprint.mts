#!/usr/bin/env tsx
/**
 * HTTP/2 fingerprint (Akamai) audit.
 *
 * Uses the same tls.peet.ws capture as tls-ja4.mts but focuses on the
 * HTTP/2 surface:
 *   - SETTINGS frame values and order
 *   - WINDOW_UPDATE increment
 *   - Pseudo-header order (:method, :authority, :scheme, :path)
 *   - Regular-header order and casing
 *   - Priority frame / Priority header presence
 *
 * Run:
 *   npx tsx tools/fidelity/wire/http2-fingerprint.mts --capture
 *   npx tsx tools/fidelity/wire/http2-fingerprint.mts
 */

import { argv, exit } from "node:process";
import {
  loadReference,
  referenceExists,
  saveReference,
} from "../_shared/reference-store.mts";
import { withSession } from "../_shared/opensteer.mts";

const TLS_ENDPOINT = "https://tls.peet.ws/api/all";
const REFERENCE_REL = "wire/http2-fingerprint.json";

interface H2Snapshot {
  userAgent: string;
  akamai_fingerprint?: string;
  akamai_fingerprint_hash?: string;
  sent_frames?: any[];
  pseudo_header_order?: string[];
  header_order?: string[];
  priority_header?: string | null;
}

function firstHeadersFrame(frames: any[] | undefined): any | null {
  if (!Array.isArray(frames)) return null;
  return frames.find((f) => String(f?.frame_type ?? "").toUpperCase() === "HEADERS") ?? null;
}

function extractH2Snapshot(raw: any): H2Snapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const frames = raw.http2?.sent_frames ?? [];
  const headersFrame = firstHeadersFrame(frames);
  const rawHeaders: string[] = Array.isArray(headersFrame?.headers)
    ? headersFrame.headers.map((h: string) => String(h))
    : [];
  const pseudos: string[] = [];
  const regulars: string[] = [];
  let priorityHeader: string | null = null;
  for (const line of rawHeaders) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = colon === 0 ? line.slice(0, line.indexOf(":", 1) + 0) : line.slice(0, colon);
    const fullName = line.startsWith(":")
      ? line.slice(0, line.indexOf(":", 1))
      : line.slice(0, colon);
    if (fullName.startsWith(":")) {
      pseudos.push(fullName);
    } else {
      const lower = fullName.toLowerCase();
      regulars.push(lower);
      if (lower === "priority") {
        const v = line.slice(colon + 1).trim();
        priorityHeader = v;
      }
    }
  }
  return {
    userAgent: String(raw.user_agent ?? ""),
    akamai_fingerprint: raw.http2?.akamai_fingerprint,
    akamai_fingerprint_hash: raw.http2?.akamai_fingerprint_hash,
    sent_frames: frames,
    pseudo_header_order: pseudos,
    header_order: regulars,
    priority_header: priorityHeader,
  };
}

async function captureChrome(): Promise<H2Snapshot> {
  return await withSession(async (session) => {
    session.goto(TLS_ENDPOINT);
    const text = session.eval<string>("return document.body.innerText;");
    const json = JSON.parse(String(text ?? "{}"));
    const snap = extractH2Snapshot(json);
    if (!snap) {
      throw new Error("No HTTP/2 information in tls.peet.ws response");
    }
    saveReference(REFERENCE_REL, snap, {
      chromeUserAgent: snap.userAgent,
      notes: "Chrome 146 HTTP/2 SETTINGS, WINDOW_UPDATE, pseudo-header order, regular header order, Priority header.",
    });
    return snap;
  });
}

async function captureSteer(): Promise<H2Snapshot> {
  const { tlsFetch } = await import(new URL("../../../src/browser/tls-fetch.js", import.meta.url).href);
  const { buildChromeHeaders } = await import(new URL("../../../src/browser/headers.js", import.meta.url).href);
  const { getProfileById } = await import(new URL("../../../src/fingerprint/profiles.js", import.meta.url).href);
  const profile = getProfileById("mac-chrome-146-m3-retina");
  const headers = buildChromeHeaders(profile, TLS_ENDPOINT, undefined, []);
  const response = await tlsFetch(TLS_ENDPOINT, { method: "GET", redirect: "follow", headers });
  const json = await response.json();
  const snap = extractH2Snapshot(json);
  if (!snap) {
    throw new Error("No HTTP/2 information in Steer response");
  }
  return snap;
}

function summarize(snap: H2Snapshot, label: string): string {
  return `
== ${label} ==
  UA:                 ${snap.userAgent.slice(0, 120)}
  Akamai FP:          ${snap.akamai_fingerprint ?? "—"}
  Akamai hash:        ${snap.akamai_fingerprint_hash ?? "—"}
  Pseudo-order:       ${snap.pseudo_header_order?.join(", ") ?? "—"}
  Regular headers:    ${snap.header_order?.join(", ") ?? "—"}
  Priority header:    ${snap.priority_header ?? "—"}
`;
}

function compare(chrome: H2Snapshot, steer: H2Snapshot): string[] {
  const diffs: string[] = [];
  if (chrome.akamai_fingerprint !== steer.akamai_fingerprint) {
    diffs.push(`  akamai_fingerprint\n    Chrome: ${chrome.akamai_fingerprint}\n    Steer:  ${steer.akamai_fingerprint}`);
  }
  const pseudoC = (chrome.pseudo_header_order ?? []).join(",");
  const pseudoS = (steer.pseudo_header_order ?? []).join(",");
  if (pseudoC !== pseudoS) {
    diffs.push(`  pseudo_header_order\n    Chrome: ${pseudoC}\n    Steer:  ${pseudoS}`);
  }
  const hdrC = (chrome.header_order ?? []).join(",");
  const hdrS = (steer.header_order ?? []).join(",");
  if (hdrC !== hdrS) {
    diffs.push(`  header_order\n    Chrome: ${hdrC}\n    Steer:  ${hdrS}`);
  }
  const priC = chrome.priority_header ?? "";
  const priS = steer.priority_header ?? "";
  if (priC !== priS) {
    diffs.push(`  priority_header\n    Chrome: ${priC || "(absent)"}\n    Steer:  ${priS || "(absent)"}`);
  }
  return diffs;
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const snap = await captureChrome();
    console.log("Saved Chrome HTTP/2 reference.");
    console.log(summarize(snap, "Chrome 146 Reference"));
    return;
  }
  if (!referenceExists(REFERENCE_REL)) {
    console.log("No reference — run with --capture first.");
    exit(2);
  }
  const snapshot = loadReference<H2Snapshot>(REFERENCE_REL)!;
  const chrome = snapshot.value;
  const steer = await captureSteer();
  console.log(summarize(chrome, "Chrome 146 (reference)"));
  console.log(summarize(steer, "Steer"));
  const diffs = compare(chrome, steer);
  if (diffs.length === 0) {
    console.log("MATCH — HTTP/2 fingerprint matches Chrome.");
    return;
  }
  console.log("MISMATCHES:");
  for (const line of diffs) console.log(line);
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
