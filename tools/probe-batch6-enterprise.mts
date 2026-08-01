/**
 * Batch 6 — enterprise SaaS, recruiting, analytics, CRM, survey, e-sign,
 * legal, tax, insurance niches. Focus on high-business-value sites.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Enterprise SaaS / CRM
  { url: "https://www.salesforce.com/", group: "saas-crm" },
  { url: "https://www.hubspot.com/", group: "saas-crm" },
  { url: "https://www.zoho.com/", group: "saas-crm" },
  { url: "https://www.pipedrive.com/", group: "saas-crm" },
  { url: "https://www.zendesk.com/", group: "saas-crm" },

  // ATS / recruiting tools
  { url: "https://www.lever.co/", group: "ats" },
  { url: "https://www.greenhouse.io/", group: "ats" },
  { url: "https://www.workday.com/", group: "ats" },
  { url: "https://www.bamboohr.com/", group: "ats" },

  // Analytics
  { url: "https://analytics.google.com/", group: "analytics" },
  { url: "https://mixpanel.com/", group: "analytics" },
  { url: "https://amplitude.com/", group: "analytics" },
  { url: "https://www.fullstory.com/", group: "analytics" },
  { url: "https://posthog.com/", group: "analytics" },

  // Marketing automation
  { url: "https://mailchimp.com/", group: "marketing" },
  { url: "https://www.constantcontact.com/", group: "marketing" },
  { url: "https://www.klaviyo.com/", group: "marketing" },
  { url: "https://www.activecampaign.com/", group: "marketing" },

  // Survey / forms
  { url: "https://www.surveymonkey.com/", group: "survey" },
  { url: "https://www.typeform.com/", group: "survey" },
  { url: "https://www.qualtrics.com/", group: "survey" },
  { url: "https://www.jotform.com/", group: "survey" },

  // E-signature
  { url: "https://www.docusign.com/", group: "esign" },
  { url: "https://acrobat.adobe.com/us/en/sign.html", group: "esign" },
  { url: "https://www.hellosign.com/", group: "esign" },

  // Legal tech
  { url: "https://www.legalzoom.com/", group: "legal" },
  { url: "https://www.legalshield.com/", group: "legal" },
  { url: "https://www.justia.com/", group: "legal" },

  // Tax software
  { url: "https://turbotax.intuit.com/", group: "tax" },
  { url: "https://www.hrblock.com/", group: "tax" },
  { url: "https://www.taxact.com/", group: "tax" },
  { url: "https://www.freetaxusa.com/", group: "tax" },

  // Health insurance
  { url: "https://www.kaiserpermanente.org/", group: "health-ins" },
  { url: "https://www.aetna.com/", group: "health-ins" },
  { url: "https://www.bcbs.com/", group: "health-ins" },
  { url: "https://www.cigna.com/", group: "health-ins" },
  { url: "https://www.humana.com/", group: "health-ins" },

  // Real estate niches
  { url: "https://www.compass.com/", group: "realestate" },
  { url: "https://www.coldwellbanker.com/", group: "realestate" },
  { url: "https://www.sothebysrealty.com/", group: "realestate" },

  // Investment tools
  { url: "https://www.morningstar.com/", group: "invest" },
  { url: "https://seekingalpha.com/", group: "invest" },
  { url: "https://www.tradingview.com/", group: "invest" },
  { url: "https://etrade.com/", group: "invest" },

  // SMB / e-commerce platforms
  { url: "https://www.bigcommerce.com/", group: "ecom-platform" },
  { url: "https://www.squarespace.com/", group: "ecom-platform" },
  { url: "https://www.wix.com/", group: "ecom-platform" },
  { url: "https://www.weebly.com/", group: "ecom-platform" },

  // Project management
  { url: "https://monday.com/", group: "pm" },
  { url: "https://www.smartsheet.com/", group: "pm" },
  { url: "https://www.airtable.com/", group: "pm" },
  { url: "https://clickup.com/", group: "pm" },
];

interface Result {
  url: string; group: string; status: number; ms: number;
  bodyBytes: number; challenge: string; pass: boolean; error?: string;
}

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  const r: Result = {
    url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
    challenge: "?", pass: false,
  };
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 12_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const title = extractTitle(body);
    const ch = detectChallenge(resp.response.status, body, title);
    r.challenge = ch.type;
    r.pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(13)} ${site.url.padEnd(50)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(14)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\nTOTAL: ${totalPass}/${results.length} pass`);

console.log("\n=== FAILURES BY CHALLENGE TYPE ===");
const byChallenge = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? "tls-error" : r.challenge;
  if (!byChallenge.has(key)) byChallenge.set(key, []);
  byChallenge.get(key)!.push(r);
}
for (const [c, rs] of byChallenge) {
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").replace(/\/.*/, "")).join(", ")}`);
}
