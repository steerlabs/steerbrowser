import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r1 = await engineFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco")}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: "https://www.yelp.com/", destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h2 = await r2.response.text();
fs.writeFileSync("/tmp/yelp-interstitial.html", h2);
console.log("size:", h2.length);
console.log("has plv3:", h2.includes("plv3"));
console.log("has wasm:", h2.includes(".wasm"));
console.log("has WebAssembly:", h2.includes("WebAssembly"));
console.log("has atob:", h2.includes("atob"));
console.log("has TextDecoder:", h2.includes("TextDecoder"));
console.log("has new Function:", h2.includes("new Function"));
console.log("has eval:", h2.includes("eval("));
process.exit(0);
