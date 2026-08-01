// Probe: impit chrome variants against Yelp /search and /biz
import { Impit } from 'impit';

const TARGETS = [
  'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco',
  'https://www.yelp.com/biz/the-melt-san-francisco-3',
  'https://www.yelp.com/sf',
  'https://www.yelp.com/nearme/sushi',
];

async function tryOne(label, opts, url) {
  try {
    const client = new Impit(opts);
    const resp = await client.fetch(url, { method: 'GET' });
    const bytes = await resp.bytes();
    // Peek at first 300 bytes to see if it's HTML or challenge
    const text = Buffer.from(bytes.slice(0, 300)).toString('utf8').replace(/\s+/g,' ');
    return `status=${resp.status} bytes=${bytes.length} head="${text.slice(0, 120)}"`;
  } catch (err) {
    return `ERR ${err.name}: ${err.message?.split('\n')[0]?.slice(0, 100)}`;
  }
}

for (const url of TARGETS) {
  console.log(`\n-- ${url} --`);
  for (const v of ['chrome147', 'chrome146', 'chrome142']) {
    const r = await tryOne(v, { browser: v }, url);
    console.log(`  ${v}: ${r}`);
  }
}
