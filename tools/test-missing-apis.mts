/**
 * Check for missing Chrome APIs that DataDome might check.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const html = `<html><head></head><body><p id="r">waiting</p><script>
var r = {};

// Chrome-specific APIs that DataDome checks
r.userAgentData = typeof navigator.userAgentData;
if (navigator.userAgentData) {
  r.uadBrands = JSON.stringify(navigator.userAgentData.brands);
  r.uadMobile = navigator.userAgentData.mobile;
  r.uadPlatform = navigator.userAgentData.platform;
}

r.connection = typeof navigator.connection;
if (navigator.connection) {
  r.connType = navigator.connection.type;
  r.connEffective = navigator.connection.effectiveType;
  r.connDownlink = navigator.connection.downlink;
  r.connRtt = navigator.connection.rtt;
}

// Web Worker support
r.Worker = typeof Worker;
r.SharedWorker = typeof SharedWorker;

// URL.createObjectURL
r.createObjectURL = typeof URL.createObjectURL;

// Blob
r.Blob = typeof Blob;

// OffscreenCanvas
r.OffscreenCanvas = typeof OffscreenCanvas;

// Performance
r.performanceNow = typeof performance.now;
r.performanceMemory = typeof performance.memory;
if (performance.memory) {
  r.jsHeapSizeLimit = performance.memory.jsHeapSizeLimit;
}

// Crypto
r.crypto = typeof crypto;
r.cryptoSubtle = typeof crypto.subtle;
r.getRandomValues = typeof crypto.getRandomValues;

// Storage
r.localStorage = typeof localStorage;
r.sessionStorage = typeof sessionStorage;
r.indexedDB = typeof indexedDB;

// Window dimensions
r.innerWidth = window.innerWidth;
r.innerHeight = window.innerHeight;
r.outerWidth = window.outerWidth;
r.outerHeight = window.outerHeight;

// Document
r.visibilityState = document.visibilityState;
r.hidden = document.hidden;

// Screen
r.screenWidth = screen.width;
r.screenHeight = screen.height;
r.availHeight = screen.availHeight;
r.dpr = window.devicePixelRatio;
r.colorDepth = screen.colorDepth;

// Chrome object
r.chromePresent = typeof chrome !== "undefined";
r.chromeRuntime = typeof chrome !== "undefined" && typeof chrome.runtime !== "undefined";

// navigator.languages
r.languages = JSON.stringify(navigator.languages);
r.language = navigator.language;

// navigator.hardwareConcurrency
r.cpuCores = navigator.hardwareConcurrency;
r.deviceMemory = navigator.deviceMemory;

// navigator.onLine
r.onLine = navigator.onLine;

// navigator.maxTouchPoints
r.maxTouchPoints = navigator.maxTouchPoints;

document.getElementById("r").textContent = JSON.stringify(r);
</script></body></html>`;

const result = await renderPage({
  html, url: 'https://www.yelp.com/test', profile,
  cookieJar: new CookieJar(), timeout: 10000, scriptTimeout: 5000,
});

console.log('Missing API Check:');
try {
  const data = JSON.parse(result.text ?? '{}');
  for (const [k, v] of Object.entries(data)) {
    const missing = v === 'undefined' || v === undefined;
    console.log(`  ${k}: ${JSON.stringify(v)}${missing ? ' ← MISSING!' : ''}`);
  }
} catch {
  console.log('  Raw:', result.text);
}

process.exit(0);
