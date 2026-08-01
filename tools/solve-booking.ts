import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { renderPage } from "../src/renderer/engine.js";
import { applySupportedAcceptEncoding, buildChromeHeaders } from "../src/browser/headers.js";
import { parseAndExtract } from "../src/extraction/static.js";
import { isTlsFetchAvailable, tlsFetch } from "../src/browser/tls-fetch.js";

async function main() {
  const profile = selectProfile(0);
  const cookieJar = new CookieJar();
  const url = "https://www.booking.com/";

  // Step 1: Fetch challenge page with Chrome TLS
  console.log("Step 1: Fetching challenge page...");
  const headers = buildChromeHeaders(profile, url);
  if (!(await isTlsFetchAvailable())) {
    applySupportedAcceptEncoding(headers, false);
  }
  const r = await tlsFetch(url, { headers, redirect: "manual" });
  cookieJar.updateFromResponse(url, r);
  const html = await r.text();
  console.log(`  Status: ${r.status} Size: ${html.length} Cookies: ${cookieJar.getCookies().map(c => c.name)}`);

  // Step 2: Execute challenge JS
  console.log("\nStep 2: Executing challenge JS...");
  const result = await renderPage({
    html,
    url,
    profile,
    cookieJar,
    timeout: 20000,
    scriptTimeout: 10000,
    captureNetwork: true,
  });

  console.log(`  Network requests: ${result.networkLog?.entries.length ?? 0}`);
  for (const entry of result.networkLog?.entries ?? []) {
    console.log(`  ${entry.method} ${entry.url.substring(0, 80)} → ${entry.status}`);
  }
  console.log(`  Cookies after render: ${cookieJar.getCookies().map(c => c.name)}`);

  // The WAF sets an aws-waf-token cookie via the challenge page's JS
  // Check if document.cookie was set during rendering
  // Also check the rendered HTML for any meta-refresh or redirect
  const rendered = result.html;
  const metaRefresh = rendered.match(/url=([^"']+)/i)?.[1];
  if (metaRefresh) console.log(`  Meta refresh to: ${metaRefresh}`);

  // Step 3: Retry with cookies
  console.log("\nStep 3: Retrying with cookies...");
  const headers2 = buildChromeHeaders(profile, url);
  if (!(await isTlsFetchAvailable())) {
    applySupportedAcceptEncoding(headers2, false);
  }
  const cookieHeader = cookieJar.getCookieHeader(url);
  if (cookieHeader) {
    headers2["Cookie"] = cookieHeader;
    console.log(`  Cookie: ${cookieHeader.substring(0, 100)}`);
  }

  const r2 = await tlsFetch(url, { headers: headers2, redirect: "follow" });
  cookieJar.updateFromResponse(url, r2);
  const html2 = await r2.text();
  console.log(`  Status: ${r2.status} Size: ${html2.length}`);

  if (html2.length > 10000) {
    const ext = parseAndExtract(html2, url);
    console.log(`  Title: "${ext.title}" Text: ${ext.text.length} chars Links: ${ext.links.length}`);
    console.log("  SUCCESS!");
  } else {
    console.log("  Still challenged. Trying to read aws-waf-token from rendered page...");

    // The WAF challenge JS typically stores the token in a cookie named
    // aws-waf-token. Check if it was set via document.cookie in the render.
    const wafToken = rendered.match(/aws-waf-token=([^;]+)/)?.[1];
    if (wafToken) {
      console.log(`  Found aws-waf-token: ${wafToken.substring(0, 50)}`);
      cookieJar.setCookie({
        name: "aws-waf-token",
        value: wafToken,
        domain: "booking.com",
        path: "/",
        expires: null,
        secure: true,
        httpOnly: false,
        sameSite: null,
      });

      // Retry again with the WAF token
      const headers3 = buildChromeHeaders(profile, url);
      if (!(await isTlsFetchAvailable())) {
        applySupportedAcceptEncoding(headers3, false);
      }
      headers3["Cookie"] = cookieJar.getCookieHeader(url);
      const r3 = await tlsFetch(url, { headers: headers3, redirect: "follow" });
      const html3 = await r3.text();
      console.log(`  Retry with waf-token: status=${r3.status} size=${html3.length}`);
    }

    // Check the WAF script also stores token in the page itself
    const challengeScript = html.match(/<script[^>]*>([\s\S]*?awsWaf[\s\S]*?)<\/script>/i)?.[1];
    if (challengeScript) {
      const tokenMatch = challengeScript.match(/token['"]\s*:\s*['"]([\w-]+)/);
      if (tokenMatch) console.log(`  Token in script: ${tokenMatch[1]}`);
    }
  }

  process.exit(0);
}

main().catch(e => { console.error("Error:", e.message); process.exit(1); });
