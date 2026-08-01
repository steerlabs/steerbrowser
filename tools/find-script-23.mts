/**
 * Find the exact script tag that contains the initReactComponents() call —
 * is it type=module/async/defer/classic? When is it positioned?
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// Find the index of the initReactComponents() inline call
const callPos = html.indexOf("window.yelp.initReactComponents()");
if (callPos < 0) { console.log("NOT FOUND"); process.exit(0); }
console.log(`Call at pos ${callPos}`);

// Find nearest preceding <script tag
const precedingScript = html.lastIndexOf("<script", callPos);
console.log(`Preceding <script at ${precedingScript}`);
// Find the closing > of that script tag
const endTagIdx = html.indexOf(">", precedingScript);
const tag = html.slice(precedingScript, endTagIdx + 1);
console.log(`Opening tag: ${tag}`);

// Find the inline body
const bodyEnd = html.indexOf("</script>", callPos);
const body = html.slice(endTagIdx + 1, bodyEnd);
console.log(`\nBody (${body.length} chars):\n${body}`);

// Position in HTML
console.log(`\nPosition: ${((callPos / html.length) * 100).toFixed(1)}% through HTML`);
console.log(`HTML total: ${html.length}`);

// What's around it?
const ctxBefore = html.slice(Math.max(0, precedingScript - 500), precedingScript);
console.log(`\nContext BEFORE: ...${ctxBefore.slice(-500)}`);

const ctxAfter = html.slice(bodyEnd + 9, Math.min(html.length, bodyEnd + 500));
console.log(`\nContext AFTER: ${ctxAfter}...`);
process.exit(0);
