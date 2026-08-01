/**
 * Is the DataDome `hsh` actually URL-path-dependent (i.e., a fixed
 * blocklist hash) rather than fingerprint-dependent? Try several paths
 * that all get blocked and compare hashes.
 */
import { Impit } from "impit";
const inst = new Impit({ browser: "chrome147", timeout: 30_000 });

const paths = [
  "/search?find_desc=pizza",
  "/search?find_desc=tacos",
  "/search?find_desc=foo&q=bar",
  "/biz_search",
  "/biz_search?q=test",
];

for (const p of paths) {
  try {
    const r = await inst.fetch(`https://www.yelp.com${p}`);
    const html = await r.text();
    const hash = (html.match(/'hsh'\s*:\s*'([^']+)'/) || [])[1] ?? "(no challenge)";
    const cid = (html.match(/'cid'\s*:\s*'([^']+)'/) || [])[1] ?? "(none)";
    console.log(`${p.padEnd(35)} status=${r.status} hash=${hash}  cid=${cid.slice(0, 25)}`);
  } catch (e) { console.log(`${p}: ${(e as Error).message.slice(0, 50)}`); }
}
process.exit(0);
