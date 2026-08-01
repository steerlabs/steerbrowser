/**
 * Replay Chrome's exact /interstitial/ POST body through our HTTP stack.
 *
 * Hypothesis: if the server accepts Chrome's POST body (view:redirect
 * response) then our issue is purely at the encryption step — the POST
 * content is valid and our stack just needs to produce the same wire
 * bytes. If the server rejects (view:captcha + ir=...), the issue is
 * HTTP-layer: request headers, TLS fingerprint, cookies, or timing.
 *
 * Caveats:
 *   - Chrome's POST used a specific (cid, seed) pair bound to Chrome's
 *     /interstitial/ GET response. If the server invalidates seeds on
 *     first POST, this replay will fail regardless (seed already consumed).
 *   - Chrome's session cookie ("datadome") may have been bound to Chrome's
 *     IP/browser fingerprint. We're posting from the same machine so IP
 *     matches, but our impit TLS fingerprint is Chrome 147 → matches too.
 *
 * This is diagnostic only. If it passes, we get a clear path forward.
 * If it fails with the same 15 codes, we rule out POST-body content as
 * the cause.
 */

import fs from "node:fs";
import { tlsFetch } from "../src/browser/tls-fetch.js";
import { selectProfile, getProfileById } from "../src/fingerprint/profiles.js";

const CAPTURE_FILE = "/tmp/chrome-plv2-capture.json";

const raw = fs.readFileSync(CAPTURE_FILE, "utf8");
const capture = JSON.parse(raw);
const chromePostBody: string = capture.dump?.postBody;
if (!chromePostBody) {
  console.error("No postBody in Chrome capture. Re-run the probe until you have an atSend event.");
  process.exit(1);
}

console.log(`Chrome POST body: ${chromePostBody.length} bytes`);
console.log(`First 200 chars: ${chromePostBody.slice(0, 200)}`);

// Use our Chrome 147 profile for headers/TLS
const profile = getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1);

// Parse out key fields so we can log what we're replaying
const fields: Record<string, string> = {};
for (const kv of chromePostBody.split("&")) {
  const idx = kv.indexOf("=");
  if (idx === -1) continue;
  fields[kv.slice(0, idx)] = decodeURIComponent(kv.slice(idx + 1));
}
console.log(`\nReplay fields:`);
console.log(`  cid:  ${fields.cid?.slice(0, 60)}...`);
console.log(`  seed: ${fields.seed}`);
console.log(`  hash: ${fields.hash}`);
console.log(`  ps:   ${JSON.stringify(fields.ps)}`);

const postUrl = "https://geo.captcha-delivery.com/interstitial/";

// Build Chrome-like subresource headers for the POST
const headers: Record<string, string> = {
  "accept": "*/*",
  "accept-language": profile.languages.join(",") + ";q=0.9",
  "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
  "origin": "https://geo.captcha-delivery.com",
  "referer": postUrl + "?initialCid=" + (fields.cid ? "REPLAY" : "replay"),
  "sec-ch-ua": profile.secChUa,
  "sec-ch-ua-mobile": profile.secChUaMobile,
  "sec-ch-ua-platform": profile.secChUaPlatform,
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  "user-agent": profile.userAgent,
};

console.log(`\nPosting to ${postUrl}...`);
const resp = await tlsFetch(postUrl, {
  method: "POST",
  headers,
  body: chromePostBody,
  redirect: "manual",
});
console.log(`Status: ${resp.status}`);
console.log(`Headers:`);
resp.headers.forEach((v, k) => {
  if (k.toLowerCase().startsWith("set-cookie") || k === "location" || k === "content-type") {
    console.log(`  ${k}: ${v.slice(0, 120)}`);
  }
});
const body = await resp.text();
console.log(`Body (${body.length} bytes):`);
console.log(body.slice(0, 2000));
