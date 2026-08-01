/**
 * Run renderPage on a real AWS WAF challenge HTML and capture the network log
 * + any errors. Goal: identify exactly what fails.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { readFileSync } from "node:fs";

const html = readFileSync("/tmp/booking.html", "utf-8");
const profile = selectProfile(0);
const cookieJar = new CookieJar();

const t0 = Date.now();
const result = await renderPage({
  html,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 60_000,
  scriptTimeout: 45_000,
  captureNetwork: true,
});
const ms = Date.now() - t0;

console.log(`[render] elapsed=${ms}ms`);
console.log(`[render] finalUrl=${(result as any).finalUrl ?? "?"}`);

const log = (result as any).networkLog?.entries ?? [];
console.log(`[network] ${log.length} entries`);
for (const e of log) {
  const summary = `${e.method} ${e.status ?? "?"} ${e.url}`;
  console.log(`  ${summary}`);
  if (e.requestBody && typeof e.requestBody === "string") {
    console.log(`    req(${e.requestBody.length}): ${e.requestBody.slice(0, 200)}`);
  }
  if (e.responseBody && typeof e.responseBody === "string") {
    console.log(`    res(${e.responseBody.length}): ${e.responseBody.slice(0, 120)}`);
  }
}

console.log(`\n[cookies] after render:`);
for (const c of cookieJar.getCookies()) {
  console.log(`  ${c.name}=${c.value.slice(0, 60)}... domain=${c.domain} httpOnly=${c.httpOnly}`);
}

const warnings = (result as any).scriptWarnings ?? [];
if (warnings.length > 0) {
  console.log(`\n[warnings] ${warnings.length}:`);
  for (const w of warnings.slice(0, 10)) console.log(`  ${w}`);
}
