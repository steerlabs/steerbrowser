// Try other impit browser profiles on the failing sites
import { Impit } from 'impit';

const TARGETS = [
  'https://example.com',
  'https://nodejs.org/en',
  'https://developers.cloudflare.com/',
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

const BROWSERS = ['chrome136', 'chrome142', 'chrome146', 'chrome147', 'firefox144', 'firefox135'];

for (const url of TARGETS) {
  console.log(`\n-- ${url} --`);
  for (const v of BROWSERS) {
    const r = await tryOne(v, { browser: v }, url);
    console.log(`  ${v}: ${r}`);
  }
}
