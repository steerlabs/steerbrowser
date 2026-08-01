/**
 * Diagnostic: capture doordash CF managed-challenge body, then render it
 * through our engine with maximum instrumentation. Identify the FIRST
 * point where execution diverges from real Chrome.
 */
import { writeFileSync, readFileSync, existsSync } from "fs";
import { Impit } from "impit";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const HTML_PATH = "/tmp/dd-challenge.html";
const profile = getDefaultProfile();

let html: string;
if (existsSync(HTML_PATH)) {
  html = readFileSync(HTML_PATH, "utf8");
  console.log("loaded cached body, bytes:", html.length);
} else {
  const c = new Impit({ browser: "chrome" });
  const r = await c.fetch("https://www.doordash.com/", { method: "GET" });
  html = await r.text();
  writeFileSync(HTML_PATH, html);
  console.log("fetched body, bytes:", html.length, "status:", r.status);
}

// Look for known signals
console.log("\n=== KEY SIGNALS IN BODY ===");
console.log("has _cf_chl_opt:", /_cf_chl_opt/.test(html));
console.log("has cf-error-details class:", /cf-error-details/.test(html));
console.log("has error-status class:", /error-status/.test(html));
console.log("has main-XXXXX.js:", /main-\w+\.js/.test(html));
console.log("has challenge-platform script:", /challenge-platform.*scripts.*jsd.*main/.test(html));
console.log("has orchestrate URL:", /orchestrate.*managed/.test(html));

// Find every <script> block with the offending selector pattern
const scriptRegex = /<script[^>]*>([\s\S]*?)<\/script>/g;
let m;
let i = 0;
console.log("\n=== INLINE SCRIPTS (first 30 chars each) ===");
while ((m = scriptRegex.exec(html)) !== null) {
  const body = m[1].trim();
  if (!body) continue;
  console.log(`  #${i++}: ${body.slice(0, 100).replace(/\s+/g, " ")}...`);
  if (i > 30) break;
}

// Now render and trace
const cookieJar = new CookieJar();
console.log("\n=== RENDERING ===");
try {
  const result = await renderPage({
    html,
    url: "https://www.doordash.com/",
    profile,
    cookieJar,
    timeout: 20_000,
    scriptTimeout: 15_000,
    captureNetwork: true,
  });
  console.log("rendered ok");
  console.log("scripts run:", (result as any).scripts?.length);
  console.log("network requests:", (result as any).network?.length);
  if ((result as any).network) {
    for (const n of (result as any).network as any[]) {
      console.log("  net:", n.method, n.url?.slice(0, 100), "->", n.status);
    }
  }
  console.log("cookies after render:", cookieJar.getCookies().map((c) => c.name).join(","));
} catch (e: any) {
  console.log("render threw:", e?.message?.slice(0, 200));
  console.log("stack:", e?.stack?.split("\n").slice(0, 8).join("\n"));
}
