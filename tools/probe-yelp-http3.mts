/**
 * Does Yelp advertise HTTP/3 (Alt-Svc: h3=...)? If yes, force HTTP/3 and
 * see if hash changes.
 */
import { Impit } from "impit";

// First check Alt-Svc on /sf  
const inst = new Impit({ browser: "chrome147", timeout: 30_000 });
const r1 = await inst.fetch("https://www.yelp.com/sf");
const altSvc = r1.headers.get("alt-svc");
console.log(`Yelp /sf Alt-Svc: ${altSvc || "(none)"}`);

// Check /search Alt-Svc too
const r1b = await inst.fetch("https://www.yelp.com/search?find_desc=pizza");
console.log(`Yelp /search Alt-Svc: ${r1b.headers.get("alt-svc") || "(none)"}`);
await r1b.text();

// Try with HTTP/3 enabled at instance level
const h3 = new Impit({ browser: "chrome147", http3: true, timeout: 30_000 });
try {
  const r2 = await h3.fetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA", { forceHttp3: true });
  const html = await r2.text();
  const hash = (html.match(/'hsh'\s*:\s*'([^']+)'/) || [])[1] ?? "(no challenge)";
  console.log(`HTTP/3 forced: status=${r2.status} bytes=${html.length} hash=${hash}`);
} catch (e) {
  console.log(`HTTP/3 forced error: ${(e as Error).message.slice(0, 200)}`);
}

// Also: HTTP/3 without forceHttp3, just letting it negotiate
try {
  const r3 = await h3.fetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA");
  const html = await r3.text();
  const hash = (html.match(/'hsh'\s*:\s*'([^']+)'/) || [])[1] ?? "(no challenge)";
  console.log(`HTTP/3 negotiated: status=${r3.status} bytes=${html.length} hash=${hash}`);
} catch (e) {
  console.log(`HTTP/3 negotiated error: ${(e as Error).message.slice(0, 200)}`);
}
process.exit(0);
