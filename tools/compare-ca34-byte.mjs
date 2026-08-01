// Compare our 0xca34 extension against real Chrome's
import { Impit } from 'impit';

// Fetch our impit chrome_147 dump
const impit = new Impit({ browser: 'chrome147' });
const resp = await impit.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
const data = JSON.parse(await resp.text());

// Find the 51764 extension
const ext51764_ours = data.tls.extensions.find(e => e.name === 'Unknown extension 51764' || e.name?.includes('51764'));
console.log('Our chrome147 ext 51764:', JSON.stringify(ext51764_ours));

// Also look at ECH
const ech = data.tls.extensions.find(e => e.name?.toLowerCase().includes('encryptedclienthello') || e.name?.includes('65037'));
console.log('Our chrome147 ECH (65037):', JSON.stringify(ech).slice(0, 300), '...');

// Also look at ALPS (17613)
const alps = data.tls.extensions.find(e => e.name?.includes('17613') || e.name?.includes('application_settings'));
console.log('Our chrome147 ALPS (17613):', JSON.stringify(alps));

// Also look at renegotiation_info
const reneg = data.tls.extensions.find(e => e.name?.includes('65281') || e.name?.toLowerCase().includes('renegotiation'));
console.log('Our chrome147 RenegInfo (65281):', JSON.stringify(reneg));

// And the opening/closing GREASEs
const greases = data.tls.extensions.filter(e => e.name?.includes('GREASE'));
console.log('Our chrome147 GREASE extensions (count):', greases.length);
greases.forEach((g, i) => console.log(`  [${i}] ${JSON.stringify(g)}`));
