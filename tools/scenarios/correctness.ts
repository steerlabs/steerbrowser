import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const ev = async (rt: NativeRuntime, expr: string) => {
  try { return (await rt.evaluate(expr, { includeObservation: false, timeoutMs: 15000 })).value; }
  catch (e) { return { __err: e instanceof Error ? e.message : String(e) }; }
};

async function probe(url: string, checks: Record<string, string>) {
  const rt = new NativeRuntime(process.env.STEER_URL ?? "http://127.0.0.1:8788", {});
  const t0 = Date.now();
  try {
    await rt.load({ html: "", url, profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    console.log(`\n### ${url}  (loaded ${Date.now() - t0}ms)`);
    for (const [name, expr] of Object.entries(checks)) {
      const v = await ev(rt, expr);
      console.log(`  ${name}: ${JSON.stringify(v)}`);
    }
  } finally {
    await rt.close().catch(() => {});
  }
}

async function main() {
  // HN comment thread: verify comment tree renders (not degraded).
  await probe("https://news.ycombinator.com/item?id=1", {
    title: "return document.title",
    commentRows: "return document.querySelectorAll('tr.athing.comtr, .comment-tree .comtr, .comtr').length",
    commentText: "return document.querySelectorAll('.commtext, .comment .comment').length",
    storyTitle: "return (document.querySelector('.titleline a, .title a, .athing .title')||{}).textContent || null",
    bodyLen: "return (document.body?document.body.innerText:'').length",
  });
  // A busy HN thread with many comments.
  await probe("https://news.ycombinator.com/item?id=42000000", {
    title: "return document.title",
    commentRows: "return document.querySelectorAll('.comtr, tr.athing.comtr').length",
    bodyLen: "return (document.body?document.body.innerText:'').length",
  });
  // Wikipedia article body correctness: real article paragraphs, not just sidebar/nav.
  await probe("https://en.wikipedia.org/wiki/Cat", {
    title: "return document.title",
    bodyParagraphs: "return document.querySelectorAll('#mw-content-text p, .mw-parser-output > p').length",
    firstParaText: "return (document.querySelector('#mw-content-text p, .mw-parser-output > p')||{}).textContent?.slice(0,120) || null",
    infobox: "return !!document.querySelector('.infobox, table.infobox')",
    headings: "return document.querySelectorAll('#mw-content-text h2, .mw-parser-output h2').length",
    references: "return document.querySelectorAll('.references li, ol.references li').length",
  });
}
main();
