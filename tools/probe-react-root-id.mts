import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();
const ids = Array.from(html.matchAll(/id=["']([^"']+)["']/g)).map(m => m[1]).slice(0, 40);
console.log("IDs (top 40):", ids);
console.log("\ndata-reactroot?", html.includes("data-reactroot"));
console.log("react_root_props?", html.includes("react_root_props"));
const rootIdx = html.indexOf("react_root_props");
if (rootIdx > 0) console.log("  ctx:", html.slice(Math.max(0, rootIdx - 120), rootIdx + 200));
console.log("\n<div id='yelp_main'>?", html.includes("yelp_main"));
console.log("<div class='main_container'>?", /class=["'][^"']*main_container[^"']*["']/.test(html));
// Find first <div> with id
const firstDiv = /<div[^>]+id=["']([^"']+)["'][^>]*>/.exec(html);
console.log("\nfirst <div id=...>:", firstDiv ? firstDiv[1] : "(none)");
process.exit(0);
