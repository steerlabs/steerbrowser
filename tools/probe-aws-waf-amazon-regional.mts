/**
 * Verify the AWS WAF solver pipeline (Blob fix + cookie crumbling) against
 * the Amazon regional sites that previously hard-blocked at 202.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = selectProfile(0);

const targets = [
  "https://www.amazon.de/",
  "https://www.amazon.co.jp/",
  "https://www.amazon.in/",
  "https://www.amazon.com.br/",
  "https://www.amazon.fr/",
  "https://www.amazon.it/",
];

for (const url of targets) {
  const cookieJar = new CookieJar();
  const t0 = Date.now();
  try {
    const first = await engineFetch(url, {
      profile, cookieJar, referrer: "", timeout: 30_000,
      proxy: null, proxyBridgeUrl: null, method: "GET",
      destination: "document", redirect: "manual", userActivation: true,
    });
    const html = await first.response.text();
    if (first.response.status !== 202) {
      console.log(`${url} initial=${first.response.status} (no challenge) bytes=${html.length} t=${Date.now() - t0}ms`);
      continue;
    }
    await renderPage({
      html, url, profile, cookieJar,
      timeout: 30_000, scriptTimeout: 25_000, captureNetwork: false,
    });
    const wafCookie = cookieJar.getCookies().find((c) => c.name === "aws-waf-token");
    if (!wafCookie) {
      console.log(`${url} initial=202 → no aws-waf-token cookie set t=${Date.now() - t0}ms`);
      continue;
    }
    const retry = await engineFetch(url, {
      profile, cookieJar, referrer: "", timeout: 30_000,
      proxy: null, proxyBridgeUrl: null, method: "GET",
      destination: "document", redirect: "manual", userActivation: true,
    });
    const retryHtml = await retry.response.text();
    console.log(`${url} initial=202 retry=${retry.response.status} bytes=${retryHtml.length} t=${Date.now() - t0}ms`);
  } catch (e: any) {
    console.log(`${url} ERR: ${e?.message} t=${Date.now() - t0}ms`);
  }
}
