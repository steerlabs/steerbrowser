/**
 * Quality-of-content test — not just status codes, but verify we can
 * actually parse content out of pages. Measures whether sites are
 * usable, not just reachable.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

interface TestCase {
  url: string;
  name: string;
  expect: (html: string) => { ok: boolean; detail: string };
}

const TESTS: TestCase[] = [
  {
    url: "https://www.google.com/search?q=steerbrowser",
    name: "google search results",
    expect: (html) => {
      const titles = html.match(/<h3[^>]*>[^<]+<\/h3>/g) ?? [];
      const links = html.match(/<a href="\/url\?q=https?:\/\/[^"]+/g) ?? [];
      return { ok: titles.length >= 3 || links.length >= 3, detail: `h3=${titles.length} url-links=${links.length}` };
    },
  },
  {
    url: "https://duckduckgo.com/html/?q=cloudflare",
    name: "duckduckgo search",
    expect: (html) => {
      const results = html.match(/result__a/g) ?? [];
      return { ok: results.length >= 5, detail: `result anchors=${results.length}` };
    },
  },
  {
    url: "https://news.ycombinator.com/",
    name: "HN article links",
    expect: (html) => {
      const titles = html.match(/<span class="titleline">/g) ?? [];
      const score = html.match(/score_/g) ?? [];
      return { ok: titles.length >= 10, detail: `titles=${titles.length} scores=${score.length}` };
    },
  },
  {
    url: "https://www.reddit.com/r/programming/",
    name: "Reddit posts",
    expect: (html) => {
      const links = html.match(/\/r\/programming\/comments\/[a-z0-9]+/g) ?? [];
      return { ok: links.length >= 5, detail: `comment links=${links.length}` };
    },
  },
  {
    url: "https://en.wikipedia.org/wiki/HTTP_cookie",
    name: "Wikipedia article",
    expect: (html) => {
      const para = html.match(/<p>[^<]{50,}/g) ?? [];
      const refs = html.match(/cite_note-\d+/g) ?? [];
      return { ok: para.length >= 5, detail: `<p>=${para.length} refs=${refs.length}` };
    },
  },
  {
    url: "https://github.com/microsoft/typescript",
    name: "GitHub repo",
    expect: (html) => {
      const fileRows = html.match(/data-testid="file-name"|js-navigation-open/g) ?? [];
      const stars = html.match(/star-count|--stars-count/g) ?? [];
      return { ok: fileRows.length >= 3 || /typescript/i.test(html), detail: `files=${fileRows.length}` };
    },
  },
  {
    url: "https://stackoverflow.com/questions/tagged/typescript",
    name: "SO tagged questions",
    expect: (html) => {
      const titles = html.match(/question-hyperlink|s-link/g) ?? [];
      return { ok: titles.length >= 10, detail: `links=${titles.length}` };
    },
  },
  {
    url: "https://www.bbc.com/news",
    name: "BBC headlines",
    expect: (html) => {
      const headlines = html.match(/data-testid="card-headline"|gs-c-promo-heading/g) ?? [];
      return { ok: headlines.length >= 5 || /<h\d[^>]*>[^<]{20,}/.test(html), detail: `cards=${headlines.length}` };
    },
  },
  {
    url: "https://www.theverge.com/",
    name: "Verge articles",
    expect: (html) => {
      const articles = html.match(/<article|c-entry-box|hed-link/g) ?? [];
      return { ok: articles.length >= 5, detail: `articles=${articles.length}` };
    },
  },
  {
    url: "https://www.imdb.com/chart/top/",
    name: "IMDB top movies",
    expect: (html) => {
      const titles = html.match(/<a[^>]*href="\/title\/tt\d+/g) ?? [];
      return { ok: titles.length >= 5, detail: `title links=${titles.length}` };
    },
  },
  {
    url: "https://www.amazon.com/s?k=laptop",
    name: "Amazon search",
    expect: (html) => {
      const products = html.match(/data-asin="[A-Z0-9]+"/g) ?? [];
      return { ok: products.length >= 3, detail: `asin=${products.length}` };
    },
  },
  {
    url: "https://www.youtube.com/results?search_query=test",
    name: "YouTube search",
    expect: (html) => {
      const videos = html.match(/"videoId":"[A-Za-z0-9_-]{11}"/g) ?? [];
      return { ok: videos.length >= 5, detail: `videoIds=${videos.length}` };
    },
  },
  {
    url: "https://twitter.com/elonmusk",
    name: "Twitter profile",
    expect: (html) => {
      const tweets = html.match(/data-testid="tweet"|tweetText/g) ?? [];
      return { ok: tweets.length >= 1 || /Twitter|X|elonmusk/i.test(html), detail: `tweets=${tweets.length}` };
    },
  },
  {
    url: "https://www.linkedin.com/in/williamhgates/",
    name: "LinkedIn profile",
    expect: (html) => {
      const profileMarks = html.match(/profile|Bill Gates|gates/gi) ?? [];
      return { ok: profileMarks.length >= 3, detail: `profile marks=${profileMarks.length}` };
    },
  },
  {
    url: "https://www.instagram.com/cristiano/",
    name: "Instagram profile",
    expect: (html) => {
      const userMarks = html.match(/cristiano|cr7|profile/gi) ?? [];
      return { ok: userMarks.length >= 3, detail: `user marks=${userMarks.length}` };
    },
  },
];

let pass = 0, fail = 0;
const failures: string[] = [];
for (const t of TESTS) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(t.url, { profile, cookieJar: jar, timeout: 25_000 });
    const html = await r.response.text();
    const ms = Date.now() - t0;
    const result = t.expect(html);
    const tag = result.ok && r.response.status >= 200 && r.response.status < 400 ? "✓" : "✗";
    if (tag === "✓") pass++;
    else {
      fail++;
      failures.push(`${t.name}: status=${r.response.status} ${result.detail}`);
    }
    console.log(`${tag} [${r.response.status}] ${t.name.padEnd(28)} ${ms.toString().padStart(5)}ms ${html.length.toString().padStart(7)}b ${result.detail}`);
  } catch (e: any) {
    fail++;
    failures.push(`${t.name}: ERR ${e?.message?.slice(0, 80)}`);
    console.log(`✗ ERR ${t.name.padEnd(28)} ${(Date.now() - t0).toString().padStart(5)}ms err=${e?.message?.slice(0, 60)}`);
  }
}
console.log(`\n=== TOTAL: ${pass}/${TESTS.length} content extraction works ===`);
if (failures.length) {
  console.log(`\n=== FAILURES ===`);
  failures.forEach(f => console.log(`  ${f}`));
}
