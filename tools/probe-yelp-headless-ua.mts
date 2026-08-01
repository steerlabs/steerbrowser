/**
 * Test the exact UA puppeteer's headless Chrome uses (which gets rt:'c'
 * from DataDome). Our stack with that UA — does it also get rt:'c'?
 * If yes, the issue is UA-level; if no, it's something else.
 */
import { engineFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const base = getDefaultProfile();

// Clone profile with different variants
const variants = [
  {
    name: "HeadlessChrome-146 (2-brand)",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.0.0 Safari/537.36",
    secChUa: '"Not-A.Brand";v="24", "Chromium";v="146"',
    uaFull: "146.0.0.0",
    fullList: [ { brand: "Not-A.Brand", version: "24.0.0.0" }, { brand: "Chromium", version: "146.0.0.0" } ],
  },
  {
    name: "Chrome-146 (3-brand)",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
    secChUa: '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"',
    uaFull: "146.0.7680.72",
    fullList: [
      { brand: "Chromium", version: "146.0.7680.72" },
      { brand: "Not-A.Brand", version: "24.0.0.0" },
      { brand: "Google Chrome", version: "146.0.7680.72" },
    ],
  },
  {
    name: "Chrome-147 (3-brand, current)",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
    secChUa: '"Chromium";v="147", "Not-A.Brand";v="24", "Google Chrome";v="147"',
    uaFull: "147.0.7766.100",
    fullList: [
      { brand: "Chromium", version: "147.0.7766.100" },
      { brand: "Not-A.Brand", version: "24.0.0.0" },
      { brand: "Google Chrome", version: "147.0.7766.100" },
    ],
  },
  {
    name: "Chrome-146 (2-brand, no Google Chrome)",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
    secChUa: '"Not-A.Brand";v="24", "Chromium";v="146"',
    uaFull: "146.0.0.0",
    fullList: [ { brand: "Not-A.Brand", version: "24.0.0.0" }, { brand: "Chromium", version: "146.0.0.0" } ],
  },
];

for (const v of variants) {
  const profile = {
    ...base,
    userAgent: v.ua,
    secChUa: v.secChUa,
    userAgentData: {
      ...base.userAgentData,
      uaFullVersion: v.uaFull,
      fullVersionList: v.fullList,
    },
  };

  const jar = new CookieJar();
  const url = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
  const t0 = Date.now();
  const r = await engineFetch(url, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
  const html = await r.response.text();
  const cfg = extractDataDomeConfig(html);
  console.log(`${v.name}: status=${r.response.status} rt=${cfg?.rt} t=${cfg?.t} elapsed=${Date.now() - t0}ms`);
}
process.exit(0);
