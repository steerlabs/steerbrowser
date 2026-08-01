/**
 * Batch 20 — enterprise / SSO / corporate dashboards.
 * Goal: stress Microsoft / Okta / Auth0 edges and corporate cloud portals.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Microsoft surface
  { url: "https://www.microsoft.com/", group: "ms" },
  { url: "https://azure.microsoft.com/", group: "ms" },
  { url: "https://learn.microsoft.com/en-us/", group: "ms" },
  { url: "https://office.com/", group: "ms" },
  { url: "https://outlook.live.com/", group: "ms" },
  { url: "https://www.bing.com/", group: "ms" },
  { url: "https://msteams.com/", group: "ms" },
  { url: "https://www.linkedin.com/", group: "ms" },

  // Cloud portals
  { url: "https://aws.amazon.com/", group: "cloud" },
  { url: "https://cloud.google.com/", group: "cloud" },
  { url: "https://www.oracle.com/cloud/", group: "cloud" },
  { url: "https://www.ibm.com/cloud", group: "cloud" },
  { url: "https://www.heroku.com/", group: "cloud" },
  { url: "https://www.linode.com/", group: "cloud" },

  // SSO / identity providers
  { url: "https://www.okta.com/", group: "sso" },
  { url: "https://auth0.com/", group: "sso" },
  { url: "https://www.duo.com/", group: "sso" },
  { url: "https://www.onelogin.com/", group: "sso" },
  { url: "https://www.pingidentity.com/", group: "sso" },

  // Enterprise SaaS dashboards
  { url: "https://www.atlassian.com/", group: "saas" },
  { url: "https://www.monday.com/", group: "saas" },
  { url: "https://asana.com/", group: "saas" },
  { url: "https://www.smartsheet.com/", group: "saas" },
  { url: "https://www.workday.com/", group: "saas" },
  { url: "https://www.servicenow.com/", group: "saas" },

  // CRM / sales
  { url: "https://www.hubspot.com/", group: "crm" },
  { url: "https://www.zendesk.com/", group: "crm" },
  { url: "https://mailchimp.com/", group: "crm" },

  // Dev / infra
  { url: "https://www.terraform.io/", group: "devinfra2" },
  { url: "https://www.hashicorp.com/", group: "devinfra2" },
  { url: "https://kubernetes.io/", group: "devinfra2" },
  { url: "https://www.docker.com/", group: "devinfra2" },
  { url: "https://www.gitlab.com/", group: "devinfra2" },

  // Analytics
  { url: "https://www.google.com/analytics/", group: "analytics" },
  { url: "https://amplitude.com/", group: "analytics" },
  { url: "https://mixpanel.com/", group: "analytics" },
  { url: "https://segment.com/", group: "analytics" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 20_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const ch = detectChallenge(resp.response.status, body, "");
    r.challenge = ch.type;
    r.pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.slice(0, 50).padEnd(50)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(12)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\nTOTAL: ${totalPass}/${results.length} pass (${(totalPass / results.length * 100).toFixed(1)}%)`);

console.log("\n=== FAILURES BY CHALLENGE TYPE ===");
const byChallenge = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? "tls-error" : r.challenge;
  if (!byChallenge.has(key)) byChallenge.set(key, []);
  byChallenge.get(key)!.push(r);
}
for (const [c, rs] of byChallenge) {
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").slice(0, 50)).join(", ")}`);
}
