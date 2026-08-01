import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();
console.log("fetched h len:", h.length);

const shim = `<script>window.__Z = 'shim-ran'; console.error('ZZZ shim ran');</script>`;
h = h.replace("<head>", "<head>" + shim);
console.log("shim present:", h.includes("__Z = 'shim-ran'"));

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 30_000, captureNetwork: false });
await rt.render({ scriptTimeout: 6000, skipExtraction: true });
const r = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({ Z: window.__Z || null, ddm: typeof window.ddm });` },
});
await rt.close();
console.log((r as any).evaluationResult);
process.exit(0);
