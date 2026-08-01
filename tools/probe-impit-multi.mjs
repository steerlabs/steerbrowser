// Probe: run impit chrome147/chrome146/chrome142 against multiple targets.
import { Impit } from 'impit';

const TARGETS = [
  'https://example.com',
  'https://nodejs.org/en',
  'https://developers.cloudflare.com/',
  'https://httpbin.org/headers',
  'https://news.ycombinator.com',
  'https://www.yelp.com/sf',
];

async function tryOne(label, opts, url) {
  try {
    const client = new Impit(opts);
    const resp = await client.fetch(url, { method: 'GET' });
    const bytes = await resp.bytes();
    return `OK status=${resp.status} bytes=${bytes.length}`;
  } catch (err) {
    return `ERR ${err.name}: ${err.message?.split('\n')[0]?.slice(0, 80)}`;
  }
}

for (const url of TARGETS) {
  console.log(`\n-- ${url} --`);
  for (const v of ['chrome147', 'chrome146', 'chrome142', 'chrome131']) {
    const r = await tryOne(v, { browser: v }, url);
    console.log(`  ${v}: ${r}`);
  }
}
