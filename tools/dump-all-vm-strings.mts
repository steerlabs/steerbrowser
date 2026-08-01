/**
 * Expose the full VM J table + w decoder and invoke w() for every index
 * so we get a complete index→string map. Useful for reverse engineering
 * which property name any w(N) references.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

h = h.replace(/function w\(A,Q\)\{/, `function w(A,Q){window.__w=w;window.__J=J;`);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 5000, skipExtraction: true,
  evaluation: { expression: `
    const w = window.__w;
    const J = window.__J || [];
    const out = new Array(J.length);
    for (let i = 0; i < J.length; i++) {
      try {
        const v = w(i);
        out[i] = typeof v === 'string' ? v : (typeof v === 'number' ? 'num:' + v : typeof v);
      } catch (e) { out[i] = 'err:' + (e && e.message || e); }
    }
    return JSON.stringify(out);
  ` },
});
await rt.close();
const table: string[] = JSON.parse(String((probe as any).evaluationResult));
console.log(`Dumped ${table.length} entries`);
fs.writeFileSync("/tmp/vm-decoded-table.json", JSON.stringify(table, null, 2));
// Show entries that look like identifiers/method names
const identifiers = table
  .map((v, i) => [i, v] as const)
  .filter(([, v]) => typeof v === "string" && /^[a-zA-Z_$][a-zA-Z0-9_$]{2,40}$/.test(v));
console.log(`\n${identifiers.length} identifier-like strings; showing interesting ones:`);
const needles = /battery|sensor|audio|video|canvas|getContext|Screen|screen|Orientation|orientation|CSS|devicePix|storage|permission|Notification|MIDI|HID|Serial|USB|Bluetooth|Battery|NetworkInformation|connection|effectiveType|availability|Pressure|Gamepad|Keyboard|Credential|media|Media|Clipboard|PaymentRequest|intent|Payment|Identity|identity|virtualKeyboard|devicePosture|mediaSession|wakeLock/i;
for (const [i, v] of identifiers) {
  if (needles.test(v)) console.log(`  w(${i}) = "${v}"`);
}
process.exit(0);
