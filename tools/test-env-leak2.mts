/**
 * Test v2: Use renderPage with evaluation to check environment leaks.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const testHtml = `<html><head></head><body>
<p id="result">waiting</p>
<script>
var p = {};
p.hasProcess = typeof process !== 'undefined';
p.hasRequire = typeof require !== 'undefined';
p.hasGlobal = typeof global !== 'undefined';
p.hasBuffer = typeof Buffer !== 'undefined';
p.hasDirname = typeof __dirname !== 'undefined';
p.hasModule = typeof module !== 'undefined';
p.webdriver = navigator.webdriver;
p.platform = navigator.platform;
p.steerKeys = Object.keys(window).filter(function(k) { return k.indexOf('steer') !== -1; }).length;
if (typeof process !== 'undefined') {
  p.processVersion = process.version || 'none';
  p.processTitle = process.title || 'none';
}
try { p.errorStack = new Error('test').stack.split('\\n')[1].substring(0, 60); } catch(e) { p.errorStack = 'error'; }
document.getElementById('result').textContent = JSON.stringify(p);
</script></body></html>`;

const result = await renderPage({
  html: testHtml,
  url: 'https://www.yelp.com/test',
  profile,
  cookieJar: new CookieJar(),
  timeout: 10000,
  scriptTimeout: 5000,
});

console.log('Title:', result.title);
console.log('Text:', result.text);

// Also try evaluation
const result2 = await renderPage({
  html: testHtml,
  url: 'https://www.yelp.com/test',
  profile,
  cookieJar: new CookieJar(),
  timeout: 10000,
  scriptTimeout: 5000,
  evaluation: { expression: '"hello"', timeout: 3000 },
});
console.log('Eval test:', result2.evaluationResult);

process.exit(0);
