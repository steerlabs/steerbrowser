/**
 * Debug WAF challenge solving — capture the exact verify request/response
 */
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(0); // Use profile 0 for consistency

async function debugWafChallenge() {
  // Fetch the challenge page using native fetch (for simplicity)
  const r = await fetch("https://www.booking.com/");
  const html = await r.text();
  console.log("Challenge page status:", r.status, "size:", html.length);

  // Execute with our renderer — this will fetch and execute the challenge.js
  const cookieJar = new CookieJar();
  cookieJar.updateFromResponse("https://www.booking.com/", r);

  console.log("\nExecuting challenge page with renderer...");
  const result = await renderPage({
    html,
    url: "https://www.booking.com/",
    profile,
    cookieJar,
    timeout: 20000,
    scriptTimeout: 10000,
    captureNetwork: true,
  });

  console.log("\nNetwork log:");
  for (const entry of result.networkLog?.entries ?? []) {
    console.log(`\n  ${entry.method} ${entry.url}`);
    console.log(`  Status: ${entry.status}`);
    if (entry.requestBody) {
      // Decode the request body to see what fingerprint data was sent
      const body = entry.requestBody;
      if (body.length < 2000) {
        console.log(`  Request body: ${body}`);
      } else {
        console.log(`  Request body (${body.length} chars): ${body.substring(0, 500)}...`);
      }
    }
    if (entry.responseBody) {
      console.log(`  Response body: ${entry.responseBody.substring(0, 500)}`);
    }
  }

  console.log("\nCookies after execution:");
  for (const c of cookieJar.getCookies()) {
    console.log(`  ${c.name}=${c.value.substring(0, 50)}`);
  }
}

debugWafChallenge().then(() => process.exit(0)).catch(e => {
  console.error("Error:", e.message);
  process.exit(1);
});
