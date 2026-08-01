import { Impit } from 'impit';
const impit = new Impit({ browser: 'chrome' });
try {
  const r = await impit.fetch('https://js.datadome.co/tags.js?ddk=3BD2468BAE4D73BEA0B5DE8314D745', { method: 'GET' });
  const text = await r.text();
  console.log(`status=${r.status} bytes=${text.length}`);
  console.log(`first 100 chars: ${text.slice(0, 100)}`);
} catch (e) {
  console.log(`ERR ${e.message}`);
}
process.exit(0);
