import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const html = await r2.response.text();
fs.writeFileSync("/tmp/vm-source.html", html);
// Isolate the main script tag
const scriptMatch = html.match(/<script[^>]*>([\s\S]*?)<\/script>/);
if (scriptMatch) {
  const script = scriptMatch[1]!;
  // Offset 170845 on line 21 — find column 170845 on that line
  const lines = script.split("\n");
  console.log(`total lines: ${lines.length}`);
  console.log(`line 21 length: ${lines[20]?.length ?? 0}`);
  // Extract context around offsets of interest
  const TARGETS = { pEnyX7: 170845, HDryKA: 181339, canPlayType_start: 181339, cvS5fw_maybe: null };
  const line21 = lines[20] ?? "";
  const contexts: Record<string, string> = {};
  contexts['pEnyX7@170845'] = line21.slice(170845 - 100, 170845 + 200);
  fs.writeFileSync("/tmp/vm-contexts.txt", JSON.stringify(contexts, null, 2));
  console.log(contexts);
  fs.writeFileSync("/tmp/vm-script.js", script);
}
process.exit(0);
