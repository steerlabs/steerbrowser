import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h = await r2.response.text();
// Find canPlayType occurrences
const matches = [...h.matchAll(/.{40}canPlayType.{40}/g)].slice(0, 5);
for (const m of matches) console.log(JSON.stringify(m[0]));
console.log("---");
// Also MSE
const mse = [...h.matchAll(/.{30}isTypeSupported.{30}/g)].slice(0, 5);
for (const m of mse) console.log(JSON.stringify(m[0]));
console.log("---");
// look for "probably" / "maybe" literal
const lit = [...h.matchAll(/.{30}['"](?:probably|maybe)['"].{30}/g)].slice(0, 5);
console.log(`"probably"/"maybe" literals: ${lit.length}`);
for (const m of lit) console.log(JSON.stringify(m[0]));
process.exit(0);
