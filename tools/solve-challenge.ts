/**
 * Challenge solver test — fetches a challenge page, executes its JS,
 * and retries with any cookies the scripts produce.
 */
import { Impit } from "impit";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { renderPage } from "../src/renderer/engine.js";
import { parseAndExtract } from "../src/extraction/static.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { buildChromeHeaders } from "../src/browser/headers.js";

const profile = selectProfile(42);
const client = new Impit({ browser: "chrome" });

async function fetchWithChallengeSolving(url: string): Promise<void> {
  const cookieJar = new CookieJar();

  console.log(`\n=== Fetching ${url} ===`);

  // Step 1: Initial fetch with Chrome TLS
  const headers = buildChromeHeaders(profile, url);
  const r1 = await client.fetch(url, { headers, redirect: "follow" });
  const html1 = await r1.text();
  cookieJar.updateFromResponse(url, r1);

  const challenge = detectChallenge(r1.status, html1, extractTitle(html1));
  console.log(`Initial: status=${r1.status} size=${html1.length} challenge=${challenge.type}`);

  if (challenge.type === "none" && r1.status === 200 && html1.length > 10000) {
    console.log("No challenge detected — real content received!");
    const ext = parseAndExtract(html1, url);
    console.log(`Title: "${ext.title}" Text: ${ext.text.length} chars Links: ${ext.links.length}`);
    return;
  }

  // Step 2: Execute challenge page JS with our renderer
  console.log("Executing challenge page JavaScript...");
  try {
    const renderResult = await renderPage({
      html: html1,
      url,
      profile,
      cookieJar,
      timeout: 20000,
      scriptTimeout: 10000,
      captureNetwork: true,
    });

    const networkEntries = renderResult.networkLog?.entries ?? [];
    console.log(`Render done. Network requests: ${networkEntries.length}`);
    for (const entry of networkEntries) {
      console.log(`  ${entry.method} ${entry.url.substring(0, 80)} → ${entry.status}`);
    }
    console.log(`Cookies after render: ${cookieJar.getCookies().map(c => c.name).join(", ")}`);
  } catch (e: any) {
    console.log(`Render error: ${e.message?.substring(0, 200)}`);
  }

  // Step 3: Retry with accumulated cookies + Chrome TLS
  for (let retry = 1; retry <= 3; retry++) {
    console.log(`\nRetry ${retry} with cookies...`);
    const headers2 = buildChromeHeaders(profile, url);
    const cookieHeader = cookieJar.getCookieHeader(url);
    if (cookieHeader) headers2["Cookie"] = cookieHeader;

    const r2 = await client.fetch(url, { headers: headers2, redirect: "follow" });
    const html2 = await r2.text();
    cookieJar.updateFromResponse(url, r2);

    const challenge2 = detectChallenge(r2.status, html2, extractTitle(html2));
    console.log(`  status=${r2.status} size=${html2.length} challenge=${challenge2.type}`);

    if (challenge2.type === "none" && r2.status === 200 && html2.length > 10000) {
      const ext = parseAndExtract(html2, url);
      console.log(`  SUCCESS! Title: "${ext.title}" Text: ${ext.text.length} chars Links: ${ext.links.length}`);
      return;
    }

    // If still challenged, try executing the new challenge
    if (html2.length < 20000 && challenge2.type !== "none") {
      console.log("  Re-executing challenge JS...");
      try {
        await renderPage({
          html: html2,
          url,
          profile,
          cookieJar,
          timeout: 15000,
          scriptTimeout: 8000,
          captureNetwork: true,
        });
      } catch { /* continue */ }
    }

    await new Promise(r => setTimeout(r, 1000 * retry));
  }

  console.log("FAILED to solve challenge after retries");
}

async function main() {
  await fetchWithChallengeSolving("https://www.booking.com/");
  await fetchWithChallengeSolving("https://www.amazon.com/");
  await fetchWithChallengeSolving("https://www.reddit.com/");
  process.exit(0);
}

main().catch((e) => {
  console.error("Fatal:", e.message);
  process.exit(1);
});
