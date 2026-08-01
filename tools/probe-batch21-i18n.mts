/**
 * Batch 21 — non-Latin scripts + emerging markets.
 * Stresses CJK / Cyrillic / Arabic / Hindi CDN edges and UTF-8.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Korean
  { url: "https://www.naver.com/", group: "ko" },
  { url: "https://www.daum.net/", group: "ko" },
  { url: "https://www.coupang.com/", group: "ko" },
  { url: "https://www.kakao.com/", group: "ko" },

  // Japanese
  { url: "https://www.yahoo.co.jp/", group: "jp" },
  { url: "https://www.rakuten.co.jp/", group: "jp" },
  { url: "https://www.nicovideo.jp/", group: "jp" },
  { url: "https://www.pixiv.net/", group: "jp" },
  { url: "https://www.mercari.com/jp/", group: "jp" },

  // Chinese
  { url: "https://www.baidu.com/", group: "cn" },
  { url: "https://www.weibo.com/", group: "cn" },
  { url: "https://www.taobao.com/", group: "cn" },
  { url: "https://www.qq.com/", group: "cn" },
  { url: "https://www.bilibili.com/", group: "cn" },

  // Russian
  { url: "https://yandex.ru/", group: "ru" },
  { url: "https://mail.ru/", group: "ru" },
  { url: "https://ok.ru/", group: "ru" },
  { url: "https://habr.com/", group: "ru" },

  // Arabic
  { url: "https://www.aljazeera.net/", group: "ar" },
  { url: "https://www.alarabiya.net/", group: "ar" },
  { url: "https://souq.com/", group: "ar" },

  // Hindi / Indian
  { url: "https://www.flipkart.com/", group: "in" },
  { url: "https://www.snapdeal.com/", group: "in" },
  { url: "https://www.bookmyshow.com/", group: "in" },
  { url: "https://www.indiatoday.in/", group: "in" },

  // LATAM
  { url: "https://www.mercadolibre.com.mx/", group: "latam" },
  { url: "https://www.olx.com.br/", group: "latam" },
  { url: "https://g1.globo.com/", group: "latam" },
  { url: "https://www.clarin.com/", group: "latam" },

  // Africa
  { url: "https://www.standardbank.co.za/", group: "africa" },
  { url: "https://www.news24.com/", group: "africa" },
  { url: "https://www.takealot.com/", group: "africa" },

  // Turkish / Middle East
  { url: "https://www.hurriyet.com.tr/", group: "tr" },
  { url: "https://www.sabah.com.tr/", group: "tr" },

  // Eastern European
  { url: "https://www.idnes.cz/", group: "ee" },
  { url: "https://www.onet.pl/", group: "ee" },
  { url: "https://www.wp.pl/", group: "ee" },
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
    const m = String(err?.message ?? "");
    r.error = m.includes("IllegalParameter") ? "IllegalParameter"
      : m.includes("ConnectionReset") ? "ConnectionReset"
      : m.includes("dns error") ? "DNS-NXDOMAIN"
      : m.includes("aborted") ? "aborted"
      : m.slice(0, 60);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(7)} ${site.url.slice(0, 45).padEnd(45)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(8)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\nTOTAL: ${totalPass}/${results.length} pass (${(totalPass / results.length * 100).toFixed(1)}%)`);

console.log("\n=== FAILURES BY CATEGORY ===");
const byCat = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? `tls:${r.error}` : `ch:${r.challenge}`;
  if (!byCat.has(key)) byCat.set(key, []);
  byCat.get(key)!.push(r);
}
for (const [c, rs] of byCat) {
  console.log(`  ${c.padEnd(22)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").slice(0, 45)).join(", ")}`);
}
