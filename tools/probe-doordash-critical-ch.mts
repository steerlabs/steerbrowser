/**
 * Confirm DoorDash CF challenge is gated on Critical-CH retry: if we manually
 * send the high-entropy client-hint headers, do we still get the 403? If we
 * get 200, then critical-ch retry is the missing piece.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

console.log("=== Pass 1: cold (no CH) ===");
const jar1 = new CookieJar();
const r1 = await chromeFetch("https://www.doordash.com/", { profile, cookieJar: jar1, timeout: 30_000 });
const body1 = await r1.response.text();
console.log(`status=${r1.response.status}  bytes=${body1.length}  cf-mitigated=${r1.response.headers.get("cf-mitigated")}`);
console.log(`accept-ch=${r1.response.headers.get("accept-ch")?.slice(0, 100)}…`);
console.log(`critical-ch=${r1.response.headers.get("critical-ch")?.slice(0, 100)}…`);

// Now jar1 has the accepted-CH stored. Refetch with the same jar — that
// emulates what a Critical-CH retry would do (the jar would re-emit the CH
// headers since the origin is now in the accepted-hints map).
console.log("\n=== Pass 2: warm (jar already saw Accept-CH from Pass 1) ===");
const r2 = await chromeFetch("https://www.doordash.com/", { profile, cookieJar: jar1, timeout: 30_000 });
const body2 = await r2.response.text();
console.log(`status=${r2.response.status}  bytes=${body2.length}  cf-mitigated=${r2.response.headers.get("cf-mitigated")}`);

console.log(`\naccepted-hints stored in jar:\n  ${JSON.stringify(jar1.getAcceptedClientHints("https://www.doordash.com/"))}`);
