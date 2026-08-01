/**
 * Reddit /r/programming has comments-link content but extraction failed.
 * Try rendering to see if we get post URLs after JS hydration.
 */
import { writeFileSync } from "fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const url = "https://www.reddit.com/r/programming/";
const jar = new CookieJar();

const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15_000 });
const raw = await r.response.text();
console.log(`raw: ${raw.length}b`);
console.log(`raw comment-links: ${(raw.match(/\/r\/programming\/comments\//g) ?? []).length}`);
console.log(`raw <noscript>: ${/<noscript/i.test(raw)}`);
console.log(`raw <shreddit-/<shreddit: ${(raw.match(/<shreddit/g) ?? []).length}`);

const result = await renderPage({
  html: raw, url, profile, cookieJar: jar,
  timeout: 15_000, scriptTimeout: 8_000, captureNetwork: false,
});
const rendered = (result as any).html ?? "";
console.log(`\nrendered: ${rendered.length}b`);
console.log(`rendered comment-links: ${(rendered.match(/\/r\/programming\/comments\//g) ?? []).length}`);
console.log(`rendered <shreddit-: ${(rendered.match(/<shreddit/g) ?? []).length}`);

writeFileSync("/tmp/reddit-rendered.html", rendered);

const title = (rendered.match(/<title[^>]*>([^<]*)<\/title>/) ?? [])[1] ?? "";
console.log(`title: ${title}`);
