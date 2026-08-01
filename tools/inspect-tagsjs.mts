/**
 * Fetch the actual tags.js content so we can see what it does.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';

const r = await chromeFetch("https://js.datadome.co/tags.js", {
  profile: getDefaultProfile(), timeout: 30_000,
});
const body = await r.response.text();
console.log(`status=${r.response.status}  len=${body.length}`);
console.log(`content-type: ${r.response.headers.get("content-type")}`);
console.log("\n--- full content ---");
console.log(body);
process.exit(0);
