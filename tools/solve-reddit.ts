/**
 * Reddit reCAPTCHA challenge solver test.
 *
 * Reddit's challenge page loads Google reCAPTCHA v3, which scores the session.
 * The approach: execute the page's JS in our renderer with full fingerprint
 * facade and behavioral events, let reCAPTCHA score us, then submit the form.
 */
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { renderPage } from "../src/renderer/engine.js";
import { applySupportedAcceptEncoding, buildChromeHeaders } from "../src/browser/headers.js";
import { isTlsFetchAvailable, tlsFetch } from "../src/browser/tls-fetch.js";

const profile = selectProfile(0);

async function solveReddit() {
  const cookieJar = new CookieJar();
  const url = "https://www.reddit.com/";

  // Step 1: Fetch the challenge page
  console.log("Step 1: Fetching Reddit challenge page...");
  const headers = buildChromeHeaders(profile, url);
  if (!(await isTlsFetchAvailable())) {
    applySupportedAcceptEncoding(headers, false);
  }
  const r = await tlsFetch(url, { headers, redirect: "follow" });
  const html = await r.text();
  cookieJar.updateFromResponse(url, r);
  console.log(`  Status: ${r.status} Size: ${html.length}`);
  console.log(`  Cookies: ${cookieJar.getCookies().map(c => c.name)}`);

  // Extract sitekey and form action
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "";
  const sitekey = html.match(/data-sitekey="([^"]+)"/)?.[1];
  const formAction = html.match(/<form[^>]*action="([^"]+)"/)?.[1];
  const isChallengePage = html.includes("Please wait for verification") || Boolean(sitekey);
  if (!isChallengePage && r.status === 200 && html.length > 5000) {
    console.log(`  Title: "${title.substring(0, 60)}"`);
    console.log("  No Reddit verification challenge markers found; skipping solver flow.");
    process.exit(0);
  }
  console.log(`  Sitekey: ${sitekey}`);
  console.log(`  Form action: ${formAction}`);
  if (!sitekey) {
    console.log("  No reCAPTCHA sitekey found on the challenge page; skipping the Reddit-specific solver flow.");
    process.exit(0);
  }

  // Step 2: Render the page with JS execution
  // The key: recaptcha/api.js needs to load, execute, communicate with Google,
  // and call the submit() callback. We need a long enough timeout for this.
  console.log("\nStep 2: Executing challenge page with renderer (long timeout for reCAPTCHA)...");
  let renderResult: Awaited<ReturnType<typeof renderPage>> | undefined;
  try {
    renderResult = await renderPage({
      html,
      url,
      profile,
      cookieJar,
      timeout: 30000,
      scriptTimeout: 20000,  // reCAPTCHA needs time to communicate with Google
      captureNetwork: true,
    });
  } catch (e: any) {
    console.log(`  Render error: ${e?.message ?? e}`);
    process.exit(1);
  }

  console.log(`  Network requests: ${renderResult.networkLog?.entries.length ?? 0}`);
  for (const entry of renderResult.networkLog?.entries ?? []) {
    console.log(`  ${entry.method} ${entry.url.substring(0, 80)} → ${entry.status}`);
  }
  console.log(`  Cookies after render: ${cookieJar.getCookies().map(c => c.name)}`);

  // Check if we got a reCAPTCHA token
  const renderedHtml = renderResult.html;
  const tokenInput = renderedHtml.match(/name="g-recaptcha-response"[^>]*value="([^"]*)"/)?.[1] ||
                     renderedHtml.match(/id="g-recaptcha-response"[^>]*>([^<]*)</)?.[1];
  console.log(`  Token in rendered page: ${tokenInput ? tokenInput.substring(0, 50) + "..." : "(none)"}`);

  // Step 3: If we got a token, submit the form
  if (tokenInput && formAction) {
    console.log("\nStep 3: Submitting form with token...");
    const submitUrl = new URL(formAction, url).href;
    const submitHeaders = buildChromeHeaders(profile, submitUrl, url);
    if (!(await isTlsFetchAvailable())) {
      applySupportedAcceptEncoding(submitHeaders, false);
    }
    const cookieHeader = cookieJar.getCookieHeader(submitUrl);
    if (cookieHeader) submitHeaders["Cookie"] = cookieHeader;
    submitHeaders["Content-Type"] = "application/x-www-form-urlencoded";

    const body = `g-recaptcha-response=${encodeURIComponent(tokenInput)}`;
    const r2 = await tlsFetch(submitUrl, {
      method: "POST",
      headers: submitHeaders,
      body,
      redirect: "follow",
    });
    const html2 = await r2.text();
    cookieJar.updateFromResponse(submitUrl, r2);
    console.log(`  Submit status: ${r2.status} Size: ${html2.length}`);

    const title2 = html2.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "";
    console.log(`  Title: "${title2.substring(0, 60)}"`);
    console.log(`  Has verify: ${html2.includes("verify") || html2.includes("humanity")}`);
  }

  // Step 4: Retry the homepage
  console.log("\nStep 4: Retrying homepage with cookies...");
  const headers3 = buildChromeHeaders(profile, url);
  if (!(await isTlsFetchAvailable())) {
    applySupportedAcceptEncoding(headers3, false);
  }
  const cookieHeader3 = cookieJar.getCookieHeader(url);
  if (cookieHeader3) headers3["Cookie"] = cookieHeader3;
  console.log(`  Cookie: ${cookieHeader3?.substring(0, 80)}`);

  const r3 = await tlsFetch(url, { headers: headers3, redirect: "follow" });
  const html3 = await r3.text();
  const title3 = html3.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "";
  console.log(`  Status: ${r3.status} Size: ${html3.length} Title: "${title3.substring(0, 60)}"`);
  console.log(`  Still challenged: ${html3.includes("humanity") || html3.includes("verify")}`);

  process.exit(0);
}

solveReddit().catch(e => {
  console.error("Error:", e.message);
  process.exit(1);
});
