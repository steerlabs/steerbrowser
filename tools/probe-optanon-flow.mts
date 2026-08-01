/**
 * Inspect OneTrust/Optanon script loading in Yelp /sf and whether its
 * consent callbacks fire our gtag/Snowplow init.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();

// Find inline scripts that mention Optanon/OneTrust/consent
const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
let m: RegExpExecArray | null;
while ((m = scriptRe.exec(html)) !== null) {
  const body = m[2];
  if (/Optanon|OneTrust|setConsentCookie|OnetrustActive|addCookieManagementScript/i.test(body)) {
    const src = /src=["']([^"']+)["']/.exec(m[1]);
    console.log("---");
    console.log("src:", src ? src[1] : "(inline)");
    console.log("body:", body.slice(0, 1500).replace(/\s+/g, " "));
    console.log("");
  }
}

// Find scripts that load Optanon external
const srcRe = /<script\b[^>]*src=["']([^"']+(?:cookielaw|onetrust|optanon)[^"']*)["']/gi;
while ((m = srcRe.exec(html)) !== null) {
  console.log("external optanon/onetrust src:", m[1]);
}
process.exit(0);
