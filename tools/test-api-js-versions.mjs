import { Impit } from 'impit';

async function tryVer(browser) {
  try {
    const impit = new Impit({ browser });
    const r = await impit.fetch('https://api-js.datadome.co/js/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': 'https://www.yelp.com',
        'Referer': 'https://www.yelp.com/',
      },
      body: 'jspl=test',
    });
    const text = await r.text();
    return `OK status=${r.status} body="${text.slice(0, 80)}"`;
  } catch (e) {
    return `ERR: ${e.message?.slice(0, 80)}`;
  }
}

for (const v of ['chrome147', 'chrome146', 'chrome142', 'chrome136', 'chrome131', 'firefox144']) {
  console.log(`${v}: ${await tryVer(v)}`);
}
