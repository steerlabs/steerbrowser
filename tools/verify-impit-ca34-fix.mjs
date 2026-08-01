/**
 * Verify: impit emits the 0xCA34 reserved_grease extension with a
 * 2-byte `00 00` body, matching real Chrome 146/147 byte-for-byte.
 *
 * Background: prior to the fix, rustls's `reserved_grease` field was
 * typed `Option<()>` which encoded to an empty body (`ca 34 00 00`),
 * and CloudFront / Cloudflare / Vercel rejected that ClientHello with
 * TLS `IllegalParameter`. Real Chrome 146 sends 2 data bytes (`ca 34
 * 00 02 00 00`); we now match that.
 *
 * This file doubles as a regression probe — run it after any rustls
 * or impit rebuild and confirm the 0xCA34 extension still carries a
 * 2-byte `0000` body.
 */
import { Impit } from 'impit';

const FAILING_SITES = [
  'https://example.com',
  'https://nodejs.org/en',
  'https://developers.cloudflare.com/',
];

for (const url of FAILING_SITES) {
  const impit = new Impit({ browser: 'chrome' });
  const resp = await impit.fetch(url, { method: 'GET' });
  const bytes = await resp.bytes();
  console.log(`${url}: status=${resp.status} bytes=${bytes.length}`);
  if (resp.status !== 200) {
    console.error(`  ERROR: expected status 200 at ${url}, got ${resp.status}`);
    process.exit(1);
  }
}

const impit = new Impit({ browser: 'chrome147' });
const resp = await impit.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
const data = JSON.parse(await resp.text());
const ext51764 = data.tls.extensions.find(e => e.name?.includes('51764'));
console.log(`0xCA34 (51764) body: ${JSON.stringify(ext51764)}`);
if (ext51764?.data !== '0000') {
  console.error(`  ERROR: expected 0xCA34 body "0000", got "${ext51764?.data ?? 'absent'}"`);
  process.exit(1);
}
console.log(`JA4: ${data.tls.ja4}`);
console.log('OK');
