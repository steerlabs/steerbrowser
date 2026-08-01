// Capture JA4 fingerprints for each impit Chrome variant against tls.peet.ws
import { Impit } from 'impit';

async function capture(label, opts) {
  try {
    const client = new Impit(opts);
    const resp = await client.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
    const body = await resp.text();
    const data = JSON.parse(body);
    return data;
  } catch (err) {
    return { error: err.message };
  }
}

for (const v of ['chrome147', 'chrome146', 'chrome142', 'chrome131']) {
  const data = await capture(v, { browser: v });
  if (data.error) {
    console.log(`\n== ${v} == ERR: ${data.error?.split('\n')[0]?.slice(0, 120)}`);
    continue;
  }
  console.log(`\n== ${v} ==`);
  console.log('JA4:', data.tls?.ja4);
  console.log('JA4_r:', data.tls?.ja4_r);
  console.log('peetprint:', data.tls?.peetprint);
  console.log('h2 akamai_fingerprint:', data.http2?.akamai_fingerprint);
  console.log('h2 sent_frames:', JSON.stringify(data.http2?.sent_frames?.slice(0, 3)));
}
