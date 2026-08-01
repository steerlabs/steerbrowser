#!/usr/bin/env node
/**
 * Fingerprint Harvester
 *
 * Launches a real Chrome browser via Puppeteer to capture comprehensive
 * browser fingerprints. These are saved as JSON profiles for use in steerbrowser.
 *
 * Usage: npx puppeteer browsers install chrome && node tools/harvest-fingerprints.mjs
 *
 * Requires: npm install -g puppeteer (or npx puppeteer)
 */
import puppeteer from "puppeteer";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "..", "src", "fingerprint", "harvested");

const FINGERPRINT_SCRIPT = `
(async () => {
  const fp = {};

  // Navigator
  fp.userAgent = navigator.userAgent;
  fp.platform = navigator.platform;
  fp.vendor = navigator.vendor;
  fp.languages = [...navigator.languages];
  fp.language = navigator.language;
  fp.cpuCores = navigator.hardwareConcurrency;
  fp.deviceMemory = navigator.deviceMemory;
  fp.maxTouchPoints = navigator.maxTouchPoints;
  fp.cookieEnabled = navigator.cookieEnabled;
  fp.onLine = navigator.onLine;
  fp.doNotTrack = navigator.doNotTrack;
  fp.pdfViewerEnabled = navigator.pdfViewerEnabled;
  fp.webdriver = navigator.webdriver;

  // Screen
  fp.screen = {
    width: screen.width,
    height: screen.height,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    colorDepth: screen.colorDepth,
    pixelDepth: screen.pixelDepth,
  };
  fp.devicePixelRatio = window.devicePixelRatio;
  fp.innerWidth = window.innerWidth;
  fp.innerHeight = window.innerHeight;
  fp.outerWidth = window.outerWidth;
  fp.outerHeight = window.outerHeight;

  // Plugins
  fp.pluginCount = navigator.plugins.length;
  fp.plugins = Array.from(navigator.plugins).map(p => ({
    name: p.name,
    description: p.description,
    filename: p.filename,
    mimeTypes: Array.from(p).map(mt => ({ type: mt.type, suffixes: mt.suffixes })),
  }));

  // Sec-Ch-Ua (from navigator.userAgentData)
  if (navigator.userAgentData) {
    fp.userAgentData = {
      brands: navigator.userAgentData.brands,
      mobile: navigator.userAgentData.mobile,
      platform: navigator.userAgentData.platform,
    };
    try {
      const hev = await navigator.userAgentData.getHighEntropyValues([
        'platformVersion', 'architecture', 'bitness', 'model',
        'uaFullVersion', 'fullVersionList', 'wow64'
      ]);
      fp.highEntropyValues = hev;
    } catch(e) { fp.highEntropyValues = null; }
  }

  // WebGL
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl) {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      fp.webgl = {
        vendor: debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION),
        shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
        maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
        maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
        extensions: gl.getSupportedExtensions(),
      };
    }
  } catch(e) { fp.webgl = null; }

  // Canvas fingerprint
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 50;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'top';
    ctx.font = '14px Arial';
    ctx.fillStyle = '#f60';
    ctx.fillRect(125, 1, 62, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('Cwm fjordbank glyphs vext quiz', 2, 15);
    ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
    ctx.fillText('Cwm fjordbank glyphs vext quiz', 4, 17);
    fp.canvas = {
      dataUrl: canvas.toDataURL(),
      winding: (function() {
        ctx.rect(0, 0, 10, 10);
        ctx.rect(2, 2, 6, 6);
        return !ctx.isPointInPath(5, 5, 'evenodd');
      })(),
    };
  } catch(e) { fp.canvas = null; }

  // Audio fingerprint
  try {
    const audioCtx = new OfflineAudioContext(1, 44100, 44100);
    const oscillator = audioCtx.createOscillator();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(10000, audioCtx.currentTime);
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-50, audioCtx.currentTime);
    compressor.knee.setValueAtTime(40, audioCtx.currentTime);
    compressor.ratio.setValueAtTime(12, audioCtx.currentTime);
    compressor.attack.setValueAtTime(0, audioCtx.currentTime);
    compressor.release.setValueAtTime(0.25, audioCtx.currentTime);
    oscillator.connect(compressor);
    compressor.connect(audioCtx.destination);
    oscillator.start(0);
    const buffer = await audioCtx.startRendering();
    const channelData = buffer.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i++) sum += Math.abs(channelData[i]);
    fp.audio = { fingerprint: sum };
  } catch(e) { fp.audio = null; }

  // Fonts
  try {
    const testFonts = [
      'Arial', 'Verdana', 'Times New Roman', 'Courier New', 'Georgia',
      'Palatino', 'Garamond', 'Bookman', 'Comic Sans MS', 'Trebuchet MS',
      'Arial Black', 'Impact', 'Lucida Sans Unicode', 'Tahoma', 'Lucida Console',
      'Lucida Grande', 'Geneva', 'Helvetica', 'Segoe UI', 'Roboto',
      'Open Sans', 'Lato', 'Montserrat', 'Ubuntu', 'Noto Sans',
    ];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const baseFonts = ['monospace', 'sans-serif', 'serif'];
    const testString = 'mmmmmmmmmmlli';
    const defaultWidth = {};
    const defaultHeight = {};
    for (const base of baseFonts) {
      ctx.font = '72px ' + base;
      const metrics = ctx.measureText(testString);
      defaultWidth[base] = metrics.width;
    }
    fp.fonts = testFonts.filter(font => {
      for (const base of baseFonts) {
        ctx.font = '72px "' + font + '", ' + base;
        const metrics = ctx.measureText(testString);
        if (metrics.width !== defaultWidth[base]) return true;
      }
      return false;
    });
  } catch(e) { fp.fonts = []; }

  // Speech voices
  try {
    fp.speechVoices = speechSynthesis.getVoices().map(v => ({
      name: v.name, lang: v.lang, localService: v.localService, default: v.default,
    }));
  } catch(e) { fp.speechVoices = []; }

  // Timezone
  fp.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  fp.timezoneOffset = new Date().getTimezoneOffset();

  // Performance timing
  fp.performanceTiming = performance.timing ? {
    navigationStart: performance.timing.navigationStart,
    loadEventEnd: performance.timing.loadEventEnd,
  } : null;

  // Error stack format
  try {
    throw new Error('test');
  } catch(e) {
    fp.errorStackSample = e.stack?.split('\\n').slice(0, 3);
  }

  // Media devices
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    fp.mediaDevices = devices.map(d => ({
      kind: d.kind, groupId: d.groupId, deviceId: d.deviceId ? 'yes' : 'no',
    }));
  } catch(e) { fp.mediaDevices = []; }

  // Permissions
  try {
    const perms = ['notifications', 'geolocation', 'camera', 'microphone'];
    fp.permissions = {};
    for (const name of perms) {
      try {
        const result = await navigator.permissions.query({ name });
        fp.permissions[name] = result.state;
      } catch(e) { fp.permissions[name] = 'error'; }
    }
  } catch(e) { fp.permissions = {}; }

  // Connection info
  fp.connection = navigator.connection ? {
    effectiveType: navigator.connection.effectiveType,
    rtt: navigator.connection.rtt,
    downlink: navigator.connection.downlink,
    saveData: navigator.connection.saveData,
  } : null;

  // Storage quota
  try {
    const estimate = await navigator.storage.estimate();
    fp.storageQuota = estimate.quota;
    fp.storageUsage = estimate.usage;
  } catch(e) { fp.storageQuota = null; }

  // Screen orientation
  fp.orientation = screen.orientation ? {
    type: screen.orientation.type,
    angle: screen.orientation.angle,
  } : null;

  // Chrome object
  fp.hasChrome = typeof window.chrome !== 'undefined';
  fp.chromeRuntime = typeof window.chrome?.runtime !== 'undefined';

  // matchMedia
  fp.prefersColorScheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  fp.prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  fp.pointerFine = window.matchMedia('(pointer: fine)').matches;

  return fp;
})();
`;

async function harvest() {
  console.log("Launching Chrome...");
  const browser = await puppeteer.launch({
    headless: false, // Show browser for debugging; change to true for automation
    args: [
      "--no-first-run",
      "--disable-default-apps",
      "--disable-infobars",
    ],
  });

  const page = await browser.newPage();

  // Set a standard viewport
  await page.setViewport({ width: 1920, height: 1080 });

  console.log("Navigating to about:blank...");
  await page.goto("about:blank");

  // Wait for voices to load
  await page.evaluate(() => new Promise(r => {
    if (speechSynthesis.getVoices().length > 0) return r();
    speechSynthesis.addEventListener("voiceschanged", r, { once: true });
    setTimeout(r, 2000);
  }));

  console.log("Extracting fingerprint...");
  const fingerprint = await page.evaluate(FINGERPRINT_SCRIPT);

  // Generate profile ID
  const platform = fingerprint.platform.replace(/\s+/g, "-").toLowerCase();
  const uaMatch = fingerprint.userAgent.match(/Chrome\/(\d+)/);
  const chromeVersion = uaMatch ? uaMatch[1] : "unknown";
  const profileId = `harvested-${platform}-chrome${chromeVersion}-${Date.now()}`;

  // Format as our FingerprintProfile type
  const profile = {
    id: profileId,
    userAgent: fingerprint.userAgent,
    platform: fingerprint.platform,
    vendor: fingerprint.vendor,
    languages: fingerprint.languages,
    cpuCores: fingerprint.cpuCores,
    deviceMemory: fingerprint.deviceMemory,
    screen: {
      width: fingerprint.screen.width,
      height: fingerprint.screen.height,
      availHeight: fingerprint.screen.availHeight,
      dpr: fingerprint.devicePixelRatio,
      colorDepth: fingerprint.screen.colorDepth,
    },
    secChUa: fingerprint.userAgentData
      ? fingerprint.userAgentData.brands.map(b => `"${b.brand}";v="${b.version}"`).join(", ")
      : `"Chromium";v="${chromeVersion}", "Google Chrome";v="${chromeVersion}", "Not?A_Brand";v="99"`,
    secChUaPlatform: fingerprint.userAgentData
      ? `"${fingerprint.userAgentData.platform}"`
      : `"${fingerprint.platform}"`,
    secChUaMobile: "?0",
    mediaGroupId: fingerprint.mediaDevices?.[0]?.groupId ?? "a1b2c3d4e5f6",
    storageQuota: fingerprint.storageQuota ?? 10737418240,
    timezone: fingerprint.timezone,
    webgl: fingerprint.webgl ? {
      vendor: fingerprint.webgl.vendor,
      renderer: fingerprint.webgl.renderer,
      extensions: fingerprint.webgl.extensions,
      parameters: {},
    } : { vendor: "Google Inc.", renderer: "ANGLE", extensions: [], parameters: {} },
    canvas: fingerprint.canvas ?? { dataUrl: "", winding: true },
    audio: fingerprint.audio ?? { fingerprint: 124.04347657808103 },
  };

  // Save outputs
  mkdirSync(OUTPUT_DIR, { recursive: true });

  const profilePath = join(OUTPUT_DIR, `${profileId}.json`);
  writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  console.log(`Profile saved: ${profilePath}`);

  const rawPath = join(OUTPUT_DIR, `${profileId}-raw.json`);
  writeFileSync(rawPath, JSON.stringify(fingerprint, null, 2));
  console.log(`Raw data saved: ${rawPath}`);

  // Summary
  console.log("\n=== Fingerprint Summary ===");
  console.log(`Platform: ${fingerprint.platform}`);
  console.log(`Chrome: ${chromeVersion}`);
  console.log(`Screen: ${fingerprint.screen.width}x${fingerprint.screen.height} @${fingerprint.devicePixelRatio}x`);
  console.log(`GPU: ${fingerprint.webgl?.renderer ?? 'unknown'}`);
  console.log(`Fonts: ${fingerprint.fonts?.length ?? 0} detected`);
  console.log(`Voices: ${fingerprint.speechVoices?.length ?? 0}`);
  console.log(`Audio FP: ${fingerprint.audio?.fingerprint ?? 'unknown'}`);
  console.log(`Canvas: ${fingerprint.canvas?.dataUrl ? 'captured' : 'failed'}`);
  console.log(`Timezone: ${fingerprint.timezone}`);

  await browser.close();
  console.log("\nDone! Profile ready for use in steerbrowser.");
}

harvest().catch(err => {
  console.error("Harvest failed:", err);
  process.exit(1);
});
