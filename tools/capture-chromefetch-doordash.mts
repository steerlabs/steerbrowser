/**
 * Route chromeFetch through mitmproxy:8443 to capture our wire-level
 * request to www.doordash.com (post brand-fix).
 */
import { unlinkSync } from "node:fs";

try { unlinkSync("/tmp/mitm-doordash-ours.jsonl"); } catch {}

process.env.STEER_MITM_PROXY = "http://127.0.0.1:8443";

const { chromeFetch } = await import("../src/browser/fetch.js");
const { getDefaultProfile } = await import("../src/fingerprint/profiles.js");
const { CookieJar } = await import("../src/browser/cookies.js");

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch("https://www.doordash.com/", { profile, cookieJar: jar, timeout: 30_000 });
const body = await r.response.text();
console.log(`our-stack via mitm: status=${r.response.status} bytes=${body.length}`);
process.exit(0);
