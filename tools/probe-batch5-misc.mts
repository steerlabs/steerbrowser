/**
 * Batch 5 — international, video-conferencing, password managers,
 * weather, maps, translation, video/image hosting, email, DNS,
 * fingerprint testers, ad-tech, podcast platforms, dating, books,
 * security/CDN, regional Asia, regional EU.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // International major sites (Asia)
  { url: "https://www.baidu.com/", group: "asia" },
  { url: "https://www.naver.com/", group: "asia" },
  { url: "https://www.rakuten.co.jp/", group: "asia" },
  { url: "https://www.alibaba.com/", group: "asia" },
  { url: "https://www.tmall.com/", group: "asia" },

  // International (EU)
  { url: "https://www.spiegel.de/", group: "eu" },
  { url: "https://www.lemonde.fr/", group: "eu" },
  { url: "https://www.bild.de/", group: "eu" },
  { url: "https://www.ouest-france.fr/", group: "eu" },

  // Video conferencing
  { url: "https://zoom.us/", group: "videoconf" },
  { url: "https://www.microsoft.com/en-us/microsoft-teams/group-chat-software", group: "videoconf" },
  { url: "https://meet.google.com/", group: "videoconf" },
  { url: "https://www.webex.com/", group: "videoconf" },

  // Password managers
  { url: "https://1password.com/", group: "passmgr" },
  { url: "https://www.lastpass.com/", group: "passmgr" },
  { url: "https://www.dashlane.com/", group: "passmgr" },
  { url: "https://bitwarden.com/", group: "passmgr" },
  { url: "https://www.keepersecurity.com/", group: "passmgr" },

  // Weather
  { url: "https://weather.com/", group: "weather" },
  { url: "https://www.accuweather.com/", group: "weather" },
  { url: "https://www.wunderground.com/", group: "weather" },

  // Maps
  { url: "https://maps.google.com/", group: "maps" },
  { url: "https://www.openstreetmap.org/", group: "maps" },
  { url: "https://www.bing.com/maps", group: "maps" },
  { url: "https://www.mapbox.com/", group: "maps" },

  // Email
  { url: "https://mail.google.com/", group: "email" },
  { url: "https://outlook.live.com/", group: "email" },
  { url: "https://www.proton.me/mail", group: "email" },
  { url: "https://www.fastmail.com/", group: "email" },

  // Image / video hosting
  { url: "https://imgur.com/", group: "media" },
  { url: "https://www.flickr.com/", group: "media" },
  { url: "https://vimeo.com/", group: "media" },

  // Bot fingerprint testers
  { url: "https://browserleaks.com/", group: "fp-test" },
  { url: "https://amiunique.org/", group: "fp-test" },
  { url: "https://abrahamjuliot.github.io/creepjs/", group: "fp-test" },
  { url: "https://bot.sannysoft.com/", group: "fp-test" },
  { url: "https://pixelscan.net/", group: "fp-test" },

  // Coupon / deals
  { url: "https://www.honey.com/", group: "coupon" },
  { url: "https://www.retailmenot.com/", group: "coupon" },
  { url: "https://slickdeals.net/", group: "coupon" },

  // Podcast
  { url: "https://podcasts.apple.com/", group: "podcast" },
  { url: "https://overcast.fm/", group: "podcast" },
  { url: "https://www.stitcher.com/", group: "podcast" },

  // Dating
  { url: "https://tinder.com/", group: "dating" },
  { url: "https://www.match.com/", group: "dating" },
  { url: "https://www.eharmony.com/", group: "dating" },

  // Books
  { url: "https://www.goodreads.com/", group: "books" },
  { url: "https://www.audible.com/", group: "books" },
  { url: "https://www.kobo.com/", group: "books" },

  // Security / CDN
  { url: "https://www.akamai.com/", group: "security" },
  { url: "https://www.fastly.com/", group: "security" },
  { url: "https://www.imperva.com/", group: "security" },

  // Translation / dictionary
  { url: "https://translate.google.com/", group: "translate" },
  { url: "https://www.deepl.com/translator", group: "translate" },
  { url: "https://dictionary.cambridge.org/", group: "translate" },

  // DNS / network
  { url: "https://www.cloudflare.com/learning/dns/what-is-dns/", group: "dns" },
  { url: "https://1.1.1.1/", group: "dns" },
  { url: "https://www.dns0.eu/", group: "dns" },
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(10)} ${site.url.padEnd(60)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(11)} ${p}/${rs.length} pass`);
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
