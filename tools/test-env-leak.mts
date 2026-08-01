/**
 * Test: Check what Node.js globals leak into the page VM context.
 * DataDome checks for environment inconsistencies.
 */
import { PageRuntime } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);
const jar = new CookieJar();

const testHtml = `<html><head></head><body><script>
window.__envProbe = {};
var p = window.__envProbe;

// Check for Node.js globals
p.hasProcess = typeof process !== 'undefined';
p.hasRequire = typeof require !== 'undefined';
p.hasModule = typeof module !== 'undefined';
p.hasExports = typeof exports !== 'undefined';
p.hasDirname = typeof __dirname !== 'undefined';
p.hasFilename = typeof __filename !== 'undefined';
p.hasGlobal = typeof global !== 'undefined';
p.hasBuffer = typeof Buffer !== 'undefined';

// Check process details
if (typeof process !== 'undefined') {
  p.processVersion = process.version;
  p.processPlatform = process.platform;
  p.hasProcessEnv = typeof process.env !== 'undefined';
  p.processTitle = process.title;
  p.hasProcessDlopen = typeof process.dlopen !== 'undefined';
}

// Check prototype chain
try { p.errorStack = (new Error()).stack.split('\\n').slice(0, 3).join('|'); } catch(e) { p.errorStack = 'failed'; }
try { p.functionConstructor = Function.constructor.name; } catch(e) {}
try { p.toStringTag = Object.prototype.toString.call(globalThis); } catch(e) {}

// Check window properties Chrome has
p.hasChrome = typeof chrome !== 'undefined';
p.hasCaches = typeof caches !== 'undefined';
p.hasCookieStore = typeof cookieStore !== 'undefined';
p.hasCredentialless = 'credentialless' in (window || {});
p.windowKeys = Object.keys(window).filter(function(k) {
  return k.startsWith('__steer') || k.startsWith('process') || k === 'Buffer' || k === 'global' || k === 'require' || k === 'module';
});

// Check navigator
p.webdriver = navigator.webdriver;
p.platform = navigator.platform;
p.hardwareConcurrency = navigator.hardwareConcurrency;
p.deviceMemory = navigator.deviceMemory;
p.connection = typeof navigator.connection !== 'undefined';
p.getBattery = typeof navigator.getBattery !== 'undefined';
p.bluetooth = typeof navigator.bluetooth !== 'undefined';
p.usb = typeof navigator.usb !== 'undefined';
p.serial = typeof navigator.serial !== 'undefined';
p.hid = typeof navigator.hid !== 'undefined';
p.permissions = typeof navigator.permissions !== 'undefined';
p.mediaDevices = typeof navigator.mediaDevices !== 'undefined';
p.serviceWorker = typeof navigator.serviceWorker !== 'undefined';
p.credentials = typeof navigator.credentials !== 'undefined';
p.locks = typeof navigator.locks !== 'undefined';
p.storage = typeof navigator.storage !== 'undefined';

// Check for steer-specific properties that shouldn't be visible
p.steerKeys = Object.keys(window).filter(function(k) { return k.indexOf('steer') !== -1 || k.indexOf('Steer') !== -1; }).slice(0, 10);

// Performance API
p.performanceNow = typeof performance.now;
p.performanceMemory = typeof performance.memory !== 'undefined';

// Screen
p.screenWidth = screen.width;
p.screenHeight = screen.height;
p.screenAvailHeight = screen.availHeight;
p.devicePixelRatio = window.devicePixelRatio;

// Document
p.docVisibilityState = document.visibilityState;
p.docHidden = document.hidden;

</script></body></html>`;

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: testHtml,
    url: 'https://www.yelp.com/test',
    profile,
    cookieJar: jar,
    timeout: 10000,
  });

  const result = await runtime.render({
    evaluation: {
      expression: 'JSON.stringify(window.__envProbe)',
      timeout: 5000,
    },
  });

  console.log('Environment probe:');
  try {
    const probe = JSON.parse(result.evaluationResult as string);
    for (const [key, value] of Object.entries(probe)) {
      const suspicious = key.startsWith('has') && value === true && ['hasProcess', 'hasRequire', 'hasModule', 'hasExports', 'hasDirname', 'hasFilename', 'hasGlobal', 'hasBuffer'].includes(key);
      console.log(`  ${key}: ${JSON.stringify(value)}${suspicious ? ' ← LEAK!' : ''}`);
    }
  } catch(e) {
    console.log('  Raw:', result.evaluationResult);
  }
} catch(e: any) {
  console.error('Error:', e.message);
} finally {
  await runtime.close();
}

process.exit(0);
