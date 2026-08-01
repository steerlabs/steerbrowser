/**
 * Diagnose: WHAT does the renderer drop from Google's body?
 * Compare raw HTML vs rendered HTML head/body counts and content.
 */
import { writeFileSync } from "fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const url = "https://www.google.com/search?q=steerbrowser";

const jar = new CookieJar();
const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15_000 });
const raw = await r.response.text();

console.log(`raw: ${raw.length}b`);
const rawScripts = (raw.match(/<script\b/gi) ?? []).length;
const rawNoscripts = (raw.match(/<noscript\b/gi) ?? []).length;
const rawDivs = (raw.match(/<div\b/gi) ?? []).length;
const rawSpans = (raw.match(/<span\b/gi) ?? []).length;
console.log(`raw counts: scripts=${rawScripts} noscripts=${rawNoscripts} divs=${rawDivs} spans=${rawSpans}`);

writeFileSync("/tmp/google-raw.html", raw);

const result = await renderPage({
  html: raw, url, profile, cookieJar: jar,
  timeout: 15_000, scriptTimeout: 8_000, captureNetwork: false,
});
const rendered = (result as any).html ?? "";
console.log(`\nrendered: ${rendered.length}b`);
const renScripts = (rendered.match(/<script\b/gi) ?? []).length;
const renNoscripts = (rendered.match(/<noscript\b/gi) ?? []).length;
const renDivs = (rendered.match(/<div\b/gi) ?? []).length;
const renSpans = (rendered.match(/<span\b/gi) ?? []).length;
console.log(`rendered counts: scripts=${renScripts} noscripts=${renNoscripts} divs=${renDivs} spans=${renSpans}`);

writeFileSync("/tmp/google-rendered.html", rendered);

console.log(`\n--- rendered first 1500 chars ---`);
console.log(rendered.slice(0, 1500));
console.log(`\n--- rendered last 500 chars ---`);
console.log(rendered.slice(-500));

console.log(`\nwarnings:`, (result as any).warnings?.slice(0, 10));
