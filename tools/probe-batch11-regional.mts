/**
 * Batch 11 — regional sites (Asia / EU / LatAm).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // China (note: CN sites often need GFW-friendly egress)
  { url: "https://www.baidu.com/", group: "cn" },
  { url: "https://www.weibo.com/", group: "cn" },
  { url: "https://www.taobao.com/", group: "cn" },
  { url: "https://www.jd.com/", group: "cn" },
  { url: "https://www.bilibili.com/", group: "cn" },
  { url: "https://www.douban.com/", group: "cn" },
  { url: "https://www.zhihu.com/", group: "cn" },
  { url: "https://www.alibaba.com/", group: "cn" },

  // Japan
  { url: "https://www.yahoo.co.jp/", group: "jp" },
  { url: "https://www.amazon.co.jp/", group: "jp" },
  { url: "https://www.rakuten.co.jp/", group: "jp" },
  { url: "https://www.line.me/en/", group: "jp" },
  { url: "https://www.mercari.com/jp/", group: "jp" },
  { url: "https://nicovideo.jp/", group: "jp" },

  // Korea
  { url: "https://www.naver.com/", group: "kr" },
  { url: "https://www.daum.net/", group: "kr" },
  { url: "https://www.coupang.com/", group: "kr" },
  { url: "https://www.kakao.com/", group: "kr" },

  // India
  { url: "https://www.flipkart.com/", group: "in" },
  { url: "https://www.amazon.in/", group: "in" },
  { url: "https://www.myntra.com/", group: "in" },
  { url: "https://www.makemytrip.com/", group: "in" },
  { url: "https://www.swiggy.com/", group: "in" },

  // EU misc
  { url: "https://www.amazon.de/", group: "eu" },
  { url: "https://www.amazon.fr/", group: "eu" },
  { url: "https://www.amazon.it/", group: "eu" },
  { url: "https://www.fnac.com/", group: "eu" },
  { url: "https://www.ebay.de/", group: "eu" },
  { url: "https://www.otto.de/", group: "eu" },
  { url: "https://www.cdiscount.com/", group: "eu" },
  { url: "https://www.idealo.de/", group: "eu" },

  // Russia / Eastern Europe
  { url: "https://www.yandex.ru/", group: "ru" },
  { url: "https://www.vk.com/", group: "ru" },
  { url: "https://www.ozon.ru/", group: "ru" },
  { url: "https://www.allegro.pl/", group: "pl" },

  // Latin America
  { url: "https://www.mercadolibre.com.mx/", group: "latam" },
  { url: "https://www.amazon.com.br/", group: "latam" },
  { url: "https://www.americanas.com.br/", group: "latam" },
  { url: "https://www.casasbahia.com.br/", group: "latam" },

  // Australia / NZ
  { url: "https://www.smh.com.au/", group: "anz" },
  { url: "https://www.coles.com.au/", group: "anz" },
  { url: "https://www.woolworths.com.au/", group: "anz" },
  { url: "https://www.trademe.co.nz/", group: "anz" },
  { url: "https://www.abc.net.au/news", group: "anz" },

  // Middle East / Africa
  { url: "https://www.aljazeera.com/", group: "mena" },
  { url: "https://www.souq.com/", group: "mena" },
  { url: "https://www.takealot.com/", group: "africa" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 25_000 });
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(6)} ${site.url.padEnd(45)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(6)} ${p}/${rs.length} pass`);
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
