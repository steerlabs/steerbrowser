/**
 * After our solver runs and gets a fresh datadome cookie, try /search via
 * curl-impersonate-chrome with that cookie. If curl returns 200, the issue
 * is in our chromeFetch retry path. If curl returns 403, the cookie isn't
 * actually trusted yet (something else is needed).
 */
import { execSync } from "node:child_process";
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
console.log(`solver final: status=${r.response.status}`);

const cookies = jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("captcha"));
const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join("; ");
console.log(`cookies: ${cookieHeader.slice(0, 100)}...`);

console.log("\n[curl-impersonate-chrome with our datadome cookie]");
try {
  // curl_chrome147 is curl-impersonate's Chrome 147 wrapper
  const out = execSync(
    `curl_chrome116 -sS -o /dev/null -w "%{http_code} %{size_download}" -H "cookie: ${cookieHeader.replace(/"/g, '\\"')}" "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco"`,
    { encoding: "utf8", timeout: 30_000 }
  );
  console.log(`  ${out.trim()}`);
} catch (e: any) {
  console.log(`curl error: ${e.message}`);
  // Fallback: use plain curl
  try {
    const out = execSync(
      `curl -sS -o /dev/null -w "%{http_code} %{size_download}" -H "cookie: ${cookieHeader.replace(/"/g, '\\"')}" -H "user-agent: ${profile.userAgent}" "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco"`,
      { encoding: "utf8", timeout: 30_000 }
    );
    console.log(`  plain curl: ${out.trim()}`);
  } catch (e2: any) {
    console.log(`plain curl also failed: ${e2.message}`);
  }
}
process.exit(0);
