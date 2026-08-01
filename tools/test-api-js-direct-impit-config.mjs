// Test direct POST to api-js.datadome.co with various impit configs
import { Impit } from 'impit';

const TARGET = 'https://api-js.datadome.co/js/';
const HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded', 'Origin': 'https://www.yelp.com', 'Referer': 'https://www.yelp.com/' };
const BODY = 'jspl=test';

async function tryBrowser(opts, label) {
  try {
    const impit = new Impit(opts);
    const r = await impit.fetch(TARGET, { method: 'POST', headers: HEADERS, body: BODY });
    const t = await r.text();
    return `OK status=${r.status} body="${t.slice(0, 60)}"`;
  } catch (e) {
    return `ERR ${(e.message || '').split('\n')[0].slice(0, 80)}`;
  }
}

// Try chrome variants in succession (each impit instance is fresh)
console.log('chrome147:', await tryBrowser({ browser: 'chrome147' }));
console.log('chrome146:', await tryBrowser({ browser: 'chrome146' }));
console.log('chrome142:', await tryBrowser({ browser: 'chrome142' }));
console.log('chrome142 again:', await tryBrowser({ browser: 'chrome142' }));
console.log('chrome147 again:', await tryBrowser({ browser: 'chrome147' }));
