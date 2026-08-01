// Check what chrome142 sends in ALPS body
import { Impit } from 'impit';
const impit = new Impit({ browser: 'chrome142' });
const resp = await impit.fetch('https://tls.peet.ws/api/all', { method: 'GET' });
const data = JSON.parse(await resp.text());
const alps = data.tls.extensions.find(e => e.name?.includes('17613') || e.name?.includes('application_settings'));
console.log('chrome142 ALPS (17613):', JSON.stringify(alps));

const ext51764 = data.tls.extensions.find(e => e.name?.includes('51764'));
console.log('chrome142 ext 51764 (expected absent):', JSON.stringify(ext51764));
