/**
 * Capture real AWS WAF challenges. AWS WAF is most common on:
 *  - IMDb (was; now CF)
 *  - DataDome customers behind AWS (rare)
 *  - Direct AWS WAF: custom enterprise sites, some govt portals
 *
 * Look for challenge.js + gokuProps signature.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { writeFileSync, mkdirSync } from "node:fs";

const targets = [
  "https://www.imdb.com/",
  "https://www.uspsoig.gov/",
  "https://www.usps.com/",
  "https://www.starbucks.com/",
  "https://www.zillow.com/",
  "https://www.fanatics.com/",
  "https://www.crunchyroll.com/",
  "https://www.lockerroom.com.au/",
  "https://www.glassdoor.com/",
  "https://shop.lululemon.com/",
  "https://www.macys.com/",
  "https://www.disneyplus.com/",
  // Guaranteed AWS WAF demo:
  "https://example-waf.com/",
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
      timeout: 20_000,
      proxy: null,
      proxyBridgeUrl: null,
    });
    const html = await result.response.text();
    console.log(`status=${result.response.status} bytes=${html.length} final=${result.finalUrl}`);
    const sc = result.response.headers.get("set-cookie");
    const server = result.response.headers.get("server");
    if (server) console.log(`  server: ${server}`);
    if (sc) console.log(`  set-cookie: ${sc.slice(0, 200)}`);

    const markers = [
      ["awsWafCookieDomainList", "AWS WAF cookie domain list"],
      ["challenge.js", "challenge.js script"],
      ["gokuProps", "gokuProps"],
      ["aws-waf-token", "aws-waf-token cookie/header"],
      ["awswaf.com", "awswaf.com fetch"],
      ["amzn-captcha", "Amazon captcha"],
      ["AwsWafIntegration", "AwsWafIntegration"],
      ["window.gokuProps", "window.gokuProps"],
      ["captcha.js", "captcha.js"],
      ["forceCaptcha", "forceCaptcha"],
    ];
    const hits = markers.filter(([m]) => html.includes(m));
    if (hits.length > 0) {
      console.log(`  HITS:`);
      for (const [m, desc] of hits) console.log(`    ${m}  (${desc})`);
    } else {
      console.log(`  no AWS WAF markers`);
    }
    const fname = "tools/aws-waf-captures/" + url.replace(/[^a-z0-9]/gi, "_").slice(0, 60) + ".html";
    writeFileSync(fname, html);
  } catch (err: any) {
    console.log(`  ERROR: ${err?.message ?? err}`);
  }
}
console.log("\n[capture done]");
