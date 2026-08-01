/**
 * Try different impit browser presets + HTTP/3 — does the DataDome `hsh`
 * change? If chrome147 changes hash, that's our fix. If http3 changes
 * hash AND succeeds, that's our fix.
 */
import { Impit } from "impit";

const url = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA";
const variants = [
  { label: "browser=chrome", opts: { browser: "chrome" as const, timeout: 30_000 } },
  { label: "browser=chrome146", opts: { browser: "chrome146" as const, timeout: 30_000 } },
  { label: "browser=chrome147", opts: { browser: "chrome147" as const, timeout: 30_000 } },
  { label: "browser=chrome147 + http3", opts: { browser: "chrome147" as const, http3: true, timeout: 30_000 } },
];

for (const v of variants) {
  try {
    const impit = new Impit(v.opts as any);
    // Just hit /search cold — no /sf warm-up — to isolate fingerprint impact
    const res = await impit.fetch(url, {});
    const html = await res.text();
    const hash = (html.match(/'hsh'\s*:\s*'([^']+)'/) || [])[1] ?? "(no challenge)";
    const rt = (html.match(/'rt'\s*:\s*'([^']+)'/) || [])[1] ?? "?";
    console.log(`[${v.label}]`);
    console.log(`  status=${res.status} bytes=${html.length}`);
    console.log(`  rt=${rt} hash=${hash}`);
  } catch (e) {
    console.log(`[${v.label}] error: ${(e as Error).message.slice(0, 100)}`);
  }
}
process.exit(0);
