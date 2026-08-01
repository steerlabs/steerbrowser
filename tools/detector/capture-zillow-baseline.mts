#!/usr/bin/env tsx
/**
 * Zillow / PerimeterX baseline capture — Round D5 Track 2 Phase 1.
 *
 * Compares two captures of https://www.zillow.com/:
 *   - Steer via chromeFetch (Chrome 147 TLS profile through impit)
 *   - Real Chrome 147 oracle (headed) via CDP
 *
 * Records status, response time, response headers, set-cookie headers,
 * body length, PerimeterX / px-captcha signatures, and the first 1 KiB
 * of body.
 *
 * Output: writes a JSON summary to stdout and to
 *         /tmp/detector-zillow-baseline.json. Use
 *         `node -e "console.log(require('/tmp/detector-zillow-baseline.json'))"`
 *         to inspect.
 */
import { writeFileSync } from "node:fs";
import { chromeFetch } from "../../src/browser/fetch.js";
import { selectProfile, getProfileById } from "../../src/fingerprint/profiles.js";
import { CookieJar } from "../../src/browser/cookies.js";
import { launchOracle } from "./oracle-chrome.mts";

const URL = "https://www.zillow.com/austin-tx/";
const OUT_PATH = "/tmp/detector-zillow-baseline.json";

type Capture = {
  label: string;
  url: string;
  status: number;
  elapsedMs: number;
  headers: Record<string, string>;
  cookies: string[];
  bodyLength: number;
  bodyHead: string;
  pxMarkers: Record<string, boolean>;
  error?: string;
};

function classify(html: string): Record<string, boolean> {
  return {
    hasPxCaptcha: /px-captcha|perimeterx/i.test(html),
    hasEnforcement: /_pxAction|_pxOnCaptchaSuccess|"_pxmon"/.test(html),
    hasPxScript: /client\.perimeterx\.net|\.px-cdn\.net/.test(html),
    hasHumanVerify: /Press\s*&\s*Hold|Human\s+Verification|verify\s+you\s+are\s+human/i.test(html),
    looksLikeZillowContent: /ZillowBuildOptions|data-src-list|class="hdp"|"listingData"/.test(html),
  };
}

function summariseHeaders(h: Headers | Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  const lift = (key: string, value: string) => { out[key.toLowerCase()] = value; };
  if (typeof (h as any).forEach === "function") {
    (h as Headers).forEach((value, key) => lift(key, value));
  } else if (typeof h === "object") {
    for (const [k, v] of Object.entries(h as Record<string, string>)) lift(k, v);
  }
  return out;
}

async function captureSteer(): Promise<Capture> {
  const profile = process.platform === "darwin"
    ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
    : selectProfile(1);
  const jar = new CookieJar();
  const started = Date.now();
  try {
    const r = await chromeFetch(URL, { profile, cookieJar: jar, timeout: 45000 });
    const body = await r.response.text();
    const elapsedMs = Date.now() - started;
    const headerObj = summariseHeaders(r.response.headers as any);
    return {
      label: "steer-chrome147-impit",
      url: URL,
      status: r.response.status,
      elapsedMs,
      headers: headerObj,
      cookies: (r.response.headers?.raw?.()?.["set-cookie"] ?? []) as string[],
      bodyLength: body.length,
      bodyHead: body.slice(0, 1024),
      pxMarkers: classify(body),
    };
  } catch (e: any) {
    return {
      label: "steer-chrome147-impit",
      url: URL,
      status: -1,
      elapsedMs: Date.now() - started,
      headers: {},
      cookies: [],
      bodyLength: 0,
      bodyHead: "",
      pxMarkers: {},
      error: String(e?.message ?? e),
    };
  }
}

async function captureOracle(): Promise<Capture> {
  const started = Date.now();
  const oracle = await launchOracle();
  try {
    await oracle.navigate(URL);
    // Allow JS-challenge scripts to finish (PerimeterX often sets cookies
    // during a deferred POST after the initial document loads).
    await new Promise((r) => setTimeout(r, 4000));
    const { value } = await oracle.eval<any>(`
      (() => {
        const html = document.documentElement ? document.documentElement.outerHTML : "";
        const cookies = document.cookie;
        return { html, cookies };
      })()
    `, false);
    const elapsedMs = Date.now() - started;
    const body: string = String(value?.html ?? "");
    const cookieStr: string = String(value?.cookies ?? "");
    // CDP doesn't let us grab the navigation status directly without extra
    // Network domain plumbing; record as 0 if we successfully got a document.
    return {
      label: "real-chrome-147-oracle",
      url: URL,
      status: body.length > 0 ? 200 : -1,
      elapsedMs,
      headers: {},
      cookies: cookieStr ? [cookieStr] : [],
      bodyLength: body.length,
      bodyHead: body.slice(0, 1024),
      pxMarkers: classify(body),
    };
  } catch (e: any) {
    return {
      label: "real-chrome-147-oracle",
      url: URL,
      status: -1,
      elapsedMs: Date.now() - started,
      headers: {},
      cookies: [],
      bodyLength: 0,
      bodyHead: "",
      pxMarkers: {},
      error: String(e?.message ?? e),
    };
  } finally {
    await oracle.close();
  }
}

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  const out: { steer?: Capture; oracle?: Capture; timestamp: string } = {
    timestamp: new Date().toISOString(),
  };
  if (!onlyArg || onlyArg === "steer" || onlyArg === "both") {
    console.log("[1/2] capturing Zillow via Steer …");
    out.steer = await captureSteer();
    console.log(`     status=${out.steer.status} bytes=${out.steer.bodyLength} elapsedMs=${out.steer.elapsedMs}`);
  }
  if (!onlyArg || onlyArg === "oracle" || onlyArg === "both") {
    console.log("[2/2] capturing Zillow via real Chrome 147 oracle …");
    out.oracle = await captureOracle();
    console.log(`     status=${out.oracle.status} bytes=${out.oracle.bodyLength} elapsedMs=${out.oracle.elapsedMs}`);
  }
  writeFileSync(OUT_PATH, JSON.stringify(out, null, 2), "utf8");
  console.log(`\nwrote ${OUT_PATH}`);

  if (out.steer && out.oracle) {
    console.log("\n=== Delta ===");
    console.log(`status:      steer=${out.steer.status} oracle=${out.oracle.status}`);
    console.log(`bytes:       steer=${out.steer.bodyLength} oracle=${out.oracle.bodyLength}`);
    const markerKeys = new Set([...Object.keys(out.steer.pxMarkers), ...Object.keys(out.oracle.pxMarkers)]);
    for (const k of markerKeys) {
      const s = out.steer.pxMarkers[k] ? "YES" : "no ";
      const o = out.oracle.pxMarkers[k] ? "YES" : "no ";
      const marker = s === o ? " " : "!";
      console.log(`${marker} ${k.padEnd(28)}: steer=${s} oracle=${o}`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
