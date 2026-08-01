/**
 * Hit tls.peet.ws to capture our actual TLS JA4/JA3 fingerprint and
 * compare to what real Chrome 147 sends.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(1);
const jar = new CookieJar();

try {
  const r = await chromeFetch("https://tls.peet.ws/api/clean", {
    profile, cookieJar: jar, timeout: 20_000,
  });
  const body = await r.response.text();
  console.log("Status:", r.response.status);
  console.log(body);
} catch (e: any) {
  console.log("Err:", e.message);
}
process.exit(0);
