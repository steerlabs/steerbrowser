/**
 * Layout-health probe — navigate a list of real pages and report horizontal
 * overflow (documentElement.scrollWidth vs viewport). A well-behaved page has
 * docW close to the viewport; a large positive `over` means some element is
 * forcing the document wider than the viewport (the class of bug fixed by the
 * <style>-text, percentage-table, and inline-width root fixes).
 *
 * Usage:
 *   STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/overflowprobe.ts [urlsFile]
 * Defaults to a built-in diverse list when no file is given.
 */
import { readFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const DEFAULT_URLS = [
  "https://en.wikipedia.org/wiki/Cat",
  "https://en.wikipedia.org/wiki/JavaScript",
  "https://en.wikipedia.org/wiki/Albert_Einstein",
  "https://en.wikipedia.org/wiki/World_War_II",
  "https://news.ycombinator.com/news",
  "https://news.ycombinator.com/item?id=1",
  "https://lobste.rs/",
  "https://example.com",
  "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map",
  "https://developer.mozilla.org/en-US/docs/Web/CSS",
  "https://www.rust-lang.org/",
  "https://react.dev/",
  "https://tailwindcss.com/docs/installation",
  "https://docs.djangoproject.com/en/stable/intro/tutorial01/",
  "https://flask.palletsprojects.com/en/stable/quickstart/",
  "https://pypi.org/project/requests/",
  "https://www.python.org/",
  "https://docs.python.org/3/",
  "https://blog.cloudflare.com/",
  "https://stripe.com/",
  "https://www.theguardian.com/international",
  "https://www.bbc.com/news",
  "https://apnews.com/",
  "https://www.npr.org/",
  "https://arstechnica.com/",
  "https://techcrunch.com/",
  "https://www.wikipedia.org/",
  "https://caniuse.com/",
  "https://www.gnu.org/",
  "https://www.debian.org/",
  "https://ubuntu.com/",
  "https://www.apache.org/",
  "https://html.spec.whatwg.org/",
  "https://www.w3.org/",
  "https://httpbin.org/forms/post",
];

const PROBE = `
  const de = document.documentElement;
  const vw = window.innerWidth;
  const docW = de.scrollWidth;
  return { vw, docW, over: docW - vw, docH: de.scrollHeight };
`;

async function main() {
  const fileArg = process.argv[2];
  const urls = fileArg
    ? readFileSync(fileArg, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : DEFAULT_URLS;
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";

  const rows: Array<{ url: string; vw: number; docW: number; over: number; navMs: number; err?: string }> = [];
  for (const url of urls) {
    const rt = new NativeRuntime(baseUrl, {});
    const t0 = Date.now();
    try {
      await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
      const navMs = Date.now() - t0;
      const geom = await rt.evaluate(PROBE, { includeObservation: false });
      const v = (geom.value ?? {}) as { vw: number; docW: number; over: number };
      rows.push({ url, vw: v.vw ?? 0, docW: v.docW ?? 0, over: v.over ?? 0, navMs });
    } catch (e) {
      rows.push({ url, vw: 0, docW: 0, over: 0, navMs: Date.now() - t0, err: e instanceof Error ? e.message : String(e) });
    }
    await rt.close().catch(() => {});
  }

  rows.sort((a, b) => b.over - a.over);
  let bad = 0;
  for (const r of rows) {
    const flag = r.err ? "ERR " : r.over > 80 ? "OVER" : "ok  ";
    if (!r.err && r.over > 80) bad++;
    const detail = r.err ? r.err.slice(0, 60) : `docW=${r.docW} vw=${r.vw} over=${r.over} (${r.navMs}ms)`;
    console.log(`${flag} ${detail}  ${r.url}`);
  }
  console.log(`\nSUMMARY: ${rows.length} pages, ${bad} with horizontal overflow > 80px, ${rows.filter((r) => r.err).length} errors`);
}
main().catch((e) => { console.error(e); process.exit(2); });
