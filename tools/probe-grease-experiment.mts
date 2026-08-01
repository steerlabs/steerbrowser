/**
 * Try several GREASE+UA variants on /search and observe whether DataDome's
 * `hsh` hash changes. If it changes, GREASE is in the hash input → easy
 * lever. If it doesn't, the discriminator is elsewhere (TLS/H2 frames).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const baseProfile = getProfileById("mac-chrome-146-m3-retina")!;

const variants = [
  {
    label: "current (Not-A.Brand;24)",
    profile: baseProfile,
  },
  {
    label: "Not?A_Brand;99 + Chrome 146",
    profile: { ...baseProfile,
      secChUa: '"Chromium";v="146", "Not?A_Brand";v="99", "Google Chrome";v="146"',
      userAgentData: { ...baseProfile.userAgentData,
        uaFullVersion: "146.0.7680.153",
      },
    },
  },
  {
    label: "Not.A/Brand;8 + Chrome 147",
    profile: { ...baseProfile,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
      secChUa: '"Chromium";v="147", "Not.A/Brand";v="8", "Google Chrome";v="147"',
      userAgentData: { ...baseProfile.userAgentData,
        uaFullVersion: "147.0.7702.95",
      },
    },
  },
];

for (const v of variants) {
  const jar = new CookieJar();
  // Cold /sf to mint datadome
  const r1 = await chromeFetch("https://www.yelp.com/sf", { profile: v.profile as any, cookieJar: jar, timeout: 30_000 });
  await r1.response.text();
  // Cold /search
  const r2 = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA",
    { profile: v.profile as any, cookieJar: jar, timeout: 30_000, referrer: "https://www.yelp.com/sf" });
  const html = await r2.response.text();
  const config = extractDataDomeConfig(html);
  console.log(`[${v.label}]`);
  console.log(`  /sf status: ${r1.response.status}`);
  console.log(`  /search status: ${r2.response.status} bytes=${html.length}`);
  console.log(`  rt: ${config?.rt ?? "(200 OK)"}, hash: ${config?.hsh ?? "(none)"}`);
  console.log();
}
process.exit(0);
