/**
 * Use the user's REAL Chrome profile data (from ~/Library/Application Support/Google/Chrome/Default)
 * to test /search. If cookies from the user's normal browsing make it work, we know it's
 * cookie-based trust accumulated over time.
 */
import puppeteer from "puppeteer";
import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";

// Copy the user's profile to a temp location so we don't lock their actual Chrome
const sourceProfile = path.join(os.homedir(), "Library/Application Support/Google/Chrome");
const tempProfile = "/tmp/yelp-real-profile";
if (!fs.existsSync(tempProfile)) {
  console.log("[copy] copying real Chrome profile...");
  fs.cpSync(sourceProfile, tempProfile, { recursive: true, errorOnExist: false, force: true });
  console.log("[copy] done");
}

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: false,
  args: ["--no-sandbox", `--user-data-dir=${tempProfile}`],
  defaultViewport: null,
});
try {
  const page = await browser.newPage();
  console.log("\n[1] /search direct (with user's existing cookies)");
  let r = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise(s => setTimeout(s, 4000));
  let html = await page.content();
  let challenge = html.includes("captcha-delivery") || (html.includes("DataDome") && html.length < 2000);
  console.log(`  status=${r?.status()} len=${html.length} challenge=${challenge}`);

  console.log("\n[2] /sf with same profile");
  r = await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise(s => setTimeout(s, 2000));
  html = await page.content();
  challenge = html.includes("captcha-delivery") || (html.includes("DataDome") && html.length < 2000);
  console.log(`  status=${r?.status()} len=${html.length} challenge=${challenge}`);

  console.log("\n[3] retry /search after /sf");
  r = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise(s => setTimeout(s, 3000));
  html = await page.content();
  challenge = html.includes("captcha-delivery") || (html.includes("DataDome") && html.length < 2000);
  console.log(`  status=${r?.status()} len=${html.length} challenge=${challenge} title=${await page.title()}`);

  // Cookies
  const cookies = await browser.cookies();
  const yelpCookies = cookies.filter(c => c.domain.includes("yelp"));
  console.log(`  yelp cookies (${yelpCookies.length}): ${yelpCookies.map(c => c.name).join(", ")}`);
  // Specifically interesting: datadome cookie
  const dd = yelpCookies.find(c => c.name === "datadome");
  if (dd) {
    console.log(`  datadome cookie value: ${dd.value.slice(0, 60)}...`);
    console.log(`  datadome expires: ${new Date(dd.expires * 1000).toISOString()}`);
  }
} finally {
  await browser.close();
}
process.exit(0);
