// Dump full ordered extension list from impit chrome146/147
import { Impit } from 'impit';

for (const v of ['chrome146', 'chrome147']) {
  const impit = new Impit({ browser: v });
  const resp = await impit.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
  const data = JSON.parse(await resp.text());
  console.log(`\n== ${v} extension list (ORDER = wire order) ==`);
  data.tls.extensions.forEach((e, i) => {
    const name = e.name || '<no name>';
    const data = e.data ? ` data=${e.data.slice(0, 40)}${e.data.length > 40 ? '…' : ''}` : '';
    const prot = e.protocols ? ` protocols=${JSON.stringify(e.protocols)}` : '';
    console.log(`  [${i+1}] ${name}${prot}${data}`);
  });
}
