import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { solveWithRetry } from "../src/browser/challenge-solver.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const initial = await chromeFetch("https://www.amazon.com/", { profile, cookieJar: jar, timeout: 12_000 });
console.log(`tier0: ${initial.response.status}`);
const initHtml = await initial.response.text();
const ch = detectChallenge(initial.response.status, initHtml, extractTitle(initHtml));
console.log(`challenge: ${ch.type}`);

if (ch.type !== "none") {
  const solved = await solveWithRetry("https://www.amazon.com/", profile, jar, 1, { timeout: 30_000 });
  console.log(`solved: status=${solved.status} html=${solved.html.length}b`);
  console.log(`title: ${extractTitle(solved.html)}`);
  console.log(`first 600 chars:\n${solved.html.slice(0, 600)}`);
  console.log(`\n--- has "Today's Deals" mention: ${solved.html.includes("Today's Deals") || solved.html.includes("amazon")} ---`);
}
