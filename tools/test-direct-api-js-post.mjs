import { Impit } from 'impit';

const impit = new Impit({ browser: 'chrome' });

// Minimal POST that mimics what tags.js sends
const url = 'https://api-js.datadome.co/js/';
const body = 'jspl=test123';
const headers = {
  'sec-ch-ua-platform': '"macOS"',
  'Referer': 'https://www.yelp.com/',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  'sec-ch-ua': '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"',
  'Content-Type': 'application/x-www-form-urlencoded',
  'sec-ch-ua-mobile': '?0',
  'Origin': 'https://www.yelp.com',
  'Accept': '*/*',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
  'Accept-Encoding': 'gzip, deflate, br, zstd',
  'Accept-Language': 'en-US,en;q=0.9',
};

try {
  const r = await impit.fetch(url, {
    method: 'POST',
    headers,
    body,
  });
  console.log(`status=${r.status} headers=${JSON.stringify([...r.headers.entries()].slice(0,5))}`);
  const text = await r.text();
  console.log(`body (first 300): ${text.slice(0, 300)}`);
} catch (e) {
  console.log(`ERR: ${e.message?.slice(0, 600)}`);
}
process.exit(0);
