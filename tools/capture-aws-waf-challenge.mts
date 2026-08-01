/**
 * Capture an AWS WAF challenge response for study.
 * Targets: amazon.de, amazon.co.jp, amazon.in (per memory: all return 202 aws-waf).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { writeFileSync, mkdirSync } from "node:fs";

const targets = [
  "https://www.amazon.de/",
  "https://www.amazon.co.jp/",
  "https://www.amazon.in/",
  "https://www.amazon.com.br/",
  "https://www.amazon.fr/",
];

mkdirSync("tools/aws-waf-captures", { recursive: true });

for (const url of targets) {
  const profile = selectProfile(0);
  const cookieJar = new CookieJar();
  console.log(`\n=== ${url} ===`);
  try {
    const result = await chromeFetch(url, {
      profile,
      cookieJar,
      referrer: "",
      timeout: 30_000,
      proxy: null,
      proxyBridgeUrl: null,
    });
    const html = await result.response.text();
    console.log(`status=${result.response.status} bytes=${html.length}`);
    console.log(`final=${result.finalUrl}`);
    const interestingHeaders = [
      "server", "cf-mitigated", "x-amz-cf-id", "x-amzn-trace-id",
      "set-cookie", "content-type", "x-cache", "via",
    ];
    for (const h of interestingHeaders) {
      const v = result.response.headers.get(h);
      if (v) console.log(`  ${h}: ${v.slice(0, 200)}`);
    }
    const fname = "tools/aws-waf-captures/" + url.replace(/[^a-z0-9]/gi, "_") + ".html";
    writeFileSync(fname, html);
    console.log(`  saved: ${fname}`);
    // Quick markers
    const markers = [
      "awsWafCookieDomainList",
      "challenge.js",
      "gokuProps",
      "captcha.js",
      "amzn-captcha",
      "aws-waf-token",
      "g-recaptcha",
      "hcaptcha",
    ];
    for (const m of markers) {
      if (html.includes(m)) console.log(`  has marker: ${m}`);
    }
  } catch (err: any) {
    console.log(`  ERROR: ${err?.message ?? err}`);
  }
}
