/**
 * Pre-JS layer probes for the detector composite score.
 *
 * Wraps the existing tools/fidelity/wire/* harnesses so verify.mts can tally
 * TLS, HTTP/2, and per-context header-shape divergences alongside the JS-layer
 * probe output. Pre-JS signals fire before any JavaScript executes — a TLS
 * mismatch cannot be masked by any JS-level fix, so they weight HIGH.
 */

import { loadReference, referenceExists } from "../fidelity/_shared/reference-store.mts";

const TLS_REF = "wire/tls-ja4.json";
const H2_REF = "wire/http2-fingerprint.json";

export interface WireDivergence {
  layer: "tls" | "http2" | "headers";
  path: string;
  chrome: string;
  steer: string;
  weight: number;
  note?: string;
}

export interface WireReport {
  divergences: WireDivergence[];
  score: number;
  tlsChromeFingerprint?: string;
  tlsSteerFingerprint?: string;
  h2ChromeFingerprint?: string;
  h2SteerFingerprint?: string;
}

interface TlsSnapshot {
  userAgent?: string;
  ja3?: string;
  ja3_hash?: string;
  ja4?: string;
  ja4_r?: string;
  akamai_fingerprint?: string;
  http_version?: string;
  tls?: any;
  http2?: any;
}

interface H2Snapshot {
  userAgent?: string;
  akamai_fingerprint?: string;
  akamai_fingerprint_hash?: string;
  sent_frames?: any[];
  pseudo_header_order?: string[];
  header_order?: string[];
  priority_header?: string | null;
}

const TLS_ENDPOINT = "https://tls.peet.ws/api/all";

async function captureSteerTls(): Promise<TlsSnapshot> {
  const { tlsFetch } = await import(new URL("../../src/browser/tls-fetch.js", import.meta.url).href);
  const { buildChromeHeaders } = await import(new URL("../../src/browser/headers.js", import.meta.url).href);
  const { getProfileById } = await import(new URL("../../src/fingerprint/profiles.js", import.meta.url).href);
  const profile = getProfileById("mac-chrome-146-m3-retina");
  const headers = buildChromeHeaders(profile, TLS_ENDPOINT, undefined, []);
  const response = await tlsFetch(TLS_ENDPOINT, { method: "GET", redirect: "follow", headers });
  const json = await response.json();
  return extractTls(json);
}

function extractTls(raw: any): TlsSnapshot {
  if (!raw || typeof raw !== "object") return {};
  return {
    userAgent: String(raw.user_agent ?? ""),
    ja3: raw.tls?.ja3,
    ja3_hash: raw.tls?.ja3_hash,
    ja4: raw.tls?.ja4,
    ja4_r: raw.tls?.ja4_r,
    akamai_fingerprint: raw.http2?.akamai_fingerprint,
    http_version: raw.http_version,
    tls: raw.tls,
    http2: raw.http2,
  };
}

function firstHeadersFrame(frames: any[] | undefined): any | null {
  if (!Array.isArray(frames)) return null;
  return frames.find((f) => String(f?.frame_type ?? "").toUpperCase() === "HEADERS") ?? null;
}

function extractH2(raw: any): H2Snapshot {
  if (!raw || typeof raw !== "object") return {};
  const frames = raw.http2?.sent_frames ?? [];
  const headersFrame = firstHeadersFrame(frames);
  const rawHeaders: string[] = Array.isArray(headersFrame?.headers)
    ? headersFrame.headers.map((h: string) => String(h))
    : [];
  const pseudos: string[] = [];
  const regulars: string[] = [];
  let priorityHeader: string | null = null;
  for (const line of rawHeaders) {
    const fullName = line.startsWith(":")
      ? line.slice(0, line.indexOf(":", 1))
      : line.slice(0, line.indexOf(":"));
    if (fullName.startsWith(":")) {
      pseudos.push(fullName);
    } else {
      const lower = fullName.toLowerCase();
      regulars.push(lower);
      if (lower === "priority") {
        priorityHeader = line.slice(line.indexOf(":") + 1).trim();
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

/**
 * Compare TLS fingerprints and produce weighted divergences.
 *
 * Chrome 146 → curl-impersonate current delta is typically: missing one GREASE
 * extension (`ca34`) which shifts JA4 from t13d1517… to t13d1516… and changes
 * the hash suffix. Akamai H2 is identical except for an unknown-id random
 * settings entry that Chrome sends and curl-impersonate does not.
 */
export function compareTls(chrome: TlsSnapshot, steer: TlsSnapshot): WireDivergence[] {
  const out: WireDivergence[] = [];
  const chromeJA4 = chrome.ja4 ?? "";
  const steerJA4 = steer.ja4 ?? "";
  if (chromeJA4 && steerJA4 && chromeJA4 !== steerJA4) {
    // Break the JA4 prefix apart: tNdNNNNa_ciphersHash_extHash
    const [cPrefix, cCiphers, cExt] = chromeJA4.split("_");
    const [sPrefix, sCiphers, sExt] = steerJA4.split("_");
    if (cPrefix !== sPrefix) {
      out.push({ layer: "tls", path: "ja4.prefix", chrome: cPrefix, steer: sPrefix, weight: 200, note: "TLS/ALPN/SNI/version or extension-count differs" });
    }
    if (cCiphers !== sCiphers) {
      out.push({ layer: "tls", path: "ja4.ciphers", chrome: cCiphers, steer: sCiphers, weight: 200, note: "cipher suite list/order differs" });
    }
    if (cExt !== sExt) {
      out.push({ layer: "tls", path: "ja4.extensions", chrome: cExt, steer: sExt, weight: 150, note: "extension list/order differs (includes GREASE positions)" });
    }
  }
  const chromeAkamai = chrome.akamai_fingerprint ?? "";
  const steerAkamai = steer.akamai_fingerprint ?? "";
  if (chromeAkamai && steerAkamai && chromeAkamai !== steerAkamai) {
    out.push({ layer: "tls", path: "akamai_fingerprint", chrome: chromeAkamai, steer: steerAkamai, weight: 100, note: "HTTP/2 SETTINGS or WINDOW_UPDATE differs" });
  }
  if ((chrome.http_version ?? "") !== (steer.http_version ?? "")) {
    out.push({ layer: "tls", path: "http_version", chrome: String(chrome.http_version), steer: String(steer.http_version), weight: 50 });
  }
  return out;
}

export function compareH2(chrome: H2Snapshot, steer: H2Snapshot): WireDivergence[] {
  const out: WireDivergence[] = [];
  // Parse SETTINGS frame values from akamai_fingerprint format:
  // "1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p"
  const parseAkamai = (a: string | undefined) => {
    if (!a) return null;
    const parts = a.split("|");
    const settings: Record<string, string> = {};
    if (parts[0]) {
      for (const s of parts[0].split(";")) {
        const [k, v] = s.split(":");
        settings[k ?? ""] = v ?? "";
      }
    }
    return {
      settings,
      windowUpdate: parts[1] ?? "",
      streamId: parts[2] ?? "",
      pseudoOrder: parts[3] ?? "",
    };
  };
  const c = parseAkamai(chrome.akamai_fingerprint);
  const s = parseAkamai(steer.akamai_fingerprint);
  if (c && s) {
    for (const id of new Set([...Object.keys(c.settings), ...Object.keys(s.settings)])) {
      // Skip unknown-id random SETTINGS entries Chrome sends (id starts with empty or non-numeric prefix).
      if (id === "" || id.length > 4) continue;
      const cv = c.settings[id] ?? "(absent)";
      const sv = s.settings[id] ?? "(absent)";
      if (cv !== sv) {
        out.push({ layer: "http2", path: `SETTINGS[${id}]`, chrome: cv, steer: sv, weight: 100 });
      }
    }
    if (c.windowUpdate !== s.windowUpdate) {
      out.push({ layer: "http2", path: "WINDOW_UPDATE.increment", chrome: c.windowUpdate, steer: s.windowUpdate, weight: 100 });
    }
    if (c.pseudoOrder !== s.pseudoOrder) {
      out.push({ layer: "http2", path: "pseudo_header_order", chrome: c.pseudoOrder, steer: s.pseudoOrder, weight: 150 });
    }
  }
  const cHdr = (chrome.header_order ?? []).join(",");
  const sHdr = (steer.header_order ?? []).join(",");
  if (cHdr && sHdr && cHdr !== sHdr) {
    out.push({ layer: "http2", path: "regular_header_order", chrome: cHdr, steer: sHdr, weight: 75 });
  }
  // HPACK casing: Chrome emits all lowercase. Any uppercase letter in steer is a leak.
  const sHeaderKeys = steer.header_order ?? [];
  const mixedCase = sHeaderKeys.filter((k) => k !== k.toLowerCase());
  if (mixedCase.length > 0) {
    out.push({ layer: "http2", path: "hpack_casing", chrome: "all-lowercase", steer: `mixed-case: ${mixedCase.join(",")}`, weight: 100 });
  }
  const cPri = chrome.priority_header ?? "";
  const sPri = steer.priority_header ?? "";
  if (cPri !== sPri) {
    out.push({ layer: "http2", path: "priority_header", chrome: cPri || "(absent)", steer: sPri || "(absent)", weight: 50 });
  }
  return out;
}

export async function wireProbeReport(): Promise<WireReport> {
  const divergences: WireDivergence[] = [];
  let tlsChromeFp: string | undefined;
  let tlsSteerFp: string | undefined;
  let h2ChromeFp: string | undefined;
  let h2SteerFp: string | undefined;

  // TLS (and Akamai H2 via the same capture)
  if (referenceExists(TLS_REF)) {
    const ref = loadReference<any>(TLS_REF)!;
    const chrome: TlsSnapshot = ref.value?.info ?? ref.value;
    try {
      const steer = await captureSteerTls();
      tlsChromeFp = chrome.ja4;
      tlsSteerFp = steer.ja4;
      divergences.push(...compareTls(chrome, steer));
      // Compare H2 from same capture
      h2ChromeFp = chrome.akamai_fingerprint;
      h2SteerFp = steer.akamai_fingerprint;
      divergences.push(...compareH2(extractH2(ref.value?.raw ?? {}), extractH2({ http2: { sent_frames: steer.http2?.sent_frames }, user_agent: steer.userAgent })));
    } catch (err) {
      divergences.push({
        layer: "tls",
        path: "probe.error",
        chrome: "expected live response",
        steer: String((err as Error).message ?? err),
        weight: 0,
      });
    }
  }

  // Per-context header shape — run the existing harness programmatically.
  try {
    const headerShape = await runHeaderShapeProbe();
    divergences.push(...headerShape);
  } catch (err) {
    divergences.push({
      layer: "headers",
      path: "probe.error",
      chrome: "ok",
      steer: String((err as Error).message ?? err),
      weight: 0,
    });
  }

  const score = divergences.reduce((s, d) => s + d.weight, 0);
  return { divergences, score, tlsChromeFingerprint: tlsChromeFp, tlsSteerFingerprint: tlsSteerFp, h2ChromeFingerprint: h2ChromeFp, h2SteerFingerprint: h2SteerFp };
}

async function runHeaderShapeProbe(): Promise<WireDivergence[]> {
  const { buildChromeHeaders, buildSubResourceHeaders } = await import(
    new URL("../../src/browser/headers.js", import.meta.url).href
  );
  const { getProfileById } = await import(new URL("../../src/fingerprint/profiles.js", import.meta.url).href);
  const profile = getProfileById("mac-chrome-146-m3-retina");
  const divergences: WireDivergence[] = [];

  const navHeaders = buildChromeHeaders(profile, "https://site.example/", undefined, []);
  // Accept header for navigation
  const navAccept = navHeaders["Accept"] ?? "";
  if (!/image\/avif.*signed-exchange/.test(navAccept)) {
    divergences.push({ layer: "headers", path: "nav.Accept", chrome: "...image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7", steer: navAccept, weight: 50 });
  }
  // Priority header on navigation
  if (navHeaders["Priority"] !== "u=0, i") {
    divergences.push({ layer: "headers", path: "nav.Priority", chrome: "u=0, i", steer: String(navHeaders["Priority"] ?? "(absent)"), weight: 50 });
  }
  // Sec-Fetch-* triple on navigation
  if (navHeaders["Sec-Fetch-Dest"] !== "document") {
    divergences.push({ layer: "headers", path: "nav.Sec-Fetch-Dest", chrome: "document", steer: String(navHeaders["Sec-Fetch-Dest"]), weight: 60 });
  }
  if (navHeaders["Sec-Fetch-Mode"] !== "navigate") {
    divergences.push({ layer: "headers", path: "nav.Sec-Fetch-Mode", chrome: "navigate", steer: String(navHeaders["Sec-Fetch-Mode"]), weight: 60 });
  }

  // Header order on navigation
  const navOrder = Object.keys(navHeaders).map((k) => k.toLowerCase()).join(",");
  const expectedNavOrder = "sec-ch-ua,sec-ch-ua-mobile,sec-ch-ua-platform,accept-language,upgrade-insecure-requests,user-agent,accept,sec-fetch-site,sec-fetch-mode,sec-fetch-user,sec-fetch-dest,accept-encoding,priority";
  if (navOrder !== expectedNavOrder) {
    divergences.push({ layer: "headers", path: "nav.order", chrome: expectedNavOrder, steer: navOrder, weight: 75 });
  }

  // Sub-resource contexts
  for (const ctx of ["script", "style", "image", "font", "xhr"] as const) {
    const h = buildSubResourceHeaders(profile, "https://cdn.example/x", "https://site.example/", ctx as any, []);
    const expectedDest: Record<string, string> = { script: "script", style: "style", image: "image", font: "font", xhr: "empty" };
    if (h["Sec-Fetch-Dest"] !== expectedDest[ctx]) {
      divergences.push({ layer: "headers", path: `${ctx}.Sec-Fetch-Dest`, chrome: expectedDest[ctx], steer: String(h["Sec-Fetch-Dest"]), weight: 60 });
    }
    const expectedMode = ctx === "xhr" || ctx === "font" ? "cors" : "no-cors";
    if (h["Sec-Fetch-Mode"] !== expectedMode) {
      divergences.push({ layer: "headers", path: `${ctx}.Sec-Fetch-Mode`, chrome: expectedMode, steer: String(h["Sec-Fetch-Mode"]), weight: 60 });
    }
    if (ctx === "font" && !("Origin" in h)) {
      divergences.push({ layer: "headers", path: "font.Origin", chrome: "(present)", steer: "(absent)", weight: 50 });
    }
  }

  return divergences;
}
