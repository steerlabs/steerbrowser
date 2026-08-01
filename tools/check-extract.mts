import { extractScripts } from '../src/renderer/scripts.js';
import fs from 'node:fs';
let h = fs.readFileSync('/tmp/yelp-interstitial.html', 'utf8');
const shim = '<script>window.__A = 1; window.__B = 2;</script>';
h = h.replace('</head>', shim + '</head>');
const s = extractScripts(h, 'https://example.com/');
console.log('scripts count:', s.length);
for (const script of s) {
  console.log(`  order=${script.order} src=${script.src} content_len=${script.content.length} head="${script.content.slice(0, 60)}"`);
}
process.exit(0);
