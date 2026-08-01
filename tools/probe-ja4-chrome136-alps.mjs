import { Impit } from 'impit';
for (const v of ['chrome136']) {
  const client = new Impit({ browser: v });
  const resp = await client.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
  const data = JSON.parse(await resp.text());
  console.log(`== ${v} ==`);
  console.log('JA4:', data.tls?.ja4);
  console.log('Wire extension order:');
  data.tls.extensions.forEach((e, i) => {
    console.log(`  [${i+1}] ${e.name}${e.protocols ? ' protocols='+JSON.stringify(e.protocols) : ''}${e.data && e.data.length < 60 ? ' data='+e.data : ''}`);
  });
}
