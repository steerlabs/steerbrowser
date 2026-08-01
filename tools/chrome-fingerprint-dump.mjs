import puppeteer from "puppeteer";
import { fileURLToPath } from "node:url";

const PINNED_CHROME_147 = fileURLToPath(new URL(`${process.cwd()}/.opensteer/chrome-147-oracle/Google Chrome.app/Contents/MacOS/Google Chrome`, import.meta.url));

const browser = await puppeteer.launch({
  executablePath: PINNED_CHROME_147,
  headless: false,
  args: ["--no-default-browser-check", "--no-first-run"],
});

const page = await browser.newPage();
await page.goto("https://example.com", { waitUntil: "domcontentloaded", timeout: 30000 });

const fp = await page.evaluate(async () => {
  const out = {};
  // Navigator properties
  out.ua = navigator.userAgent;
  out.platform = navigator.platform;
  out.vendor = navigator.vendor;
  out.vendorSub = navigator.vendorSub;
  out.language = navigator.language;
  out.languages = navigator.languages;
  out.hardwareConcurrency = navigator.hardwareConcurrency;
  out.deviceMemory = navigator.deviceMemory;
  out.maxTouchPoints = navigator.maxTouchPoints;
  out.cookieEnabled = navigator.cookieEnabled;
  out.onLine = navigator.onLine;
  out.pdfViewerEnabled = navigator.pdfViewerEnabled;
  out.doNotTrack = navigator.doNotTrack;
  out.webdriver = navigator.webdriver;
  out.productSub = navigator.productSub;
  out.product = navigator.product;
  out.appCodeName = navigator.appCodeName;
  out.appName = navigator.appName;
  out.appVersion = navigator.appVersion;
  
  // Plugins structure
  out.pluginsLength = navigator.plugins.length;
  out.plugins = [];
  for (let i = 0; i < navigator.plugins.length; i++) {
    const p = navigator.plugins[i];
    const mimes = [];
    for (let j = 0; j < p.length; j++) {
      const m = p[j];
      mimes.push({ type: m.type, suffixes: m.suffixes, description: m.description });
    }
    out.plugins.push({ name: p.name, description: p.description, filename: p.filename, length: p.length, mimes });
  }
  
  // MimeTypes
  out.mimeTypesLength = navigator.mimeTypes.length;
  out.mimeTypes = [];
  for (let i = 0; i < navigator.mimeTypes.length; i++) {
    const m = navigator.mimeTypes[i];
    out.mimeTypes.push({ type: m.type, suffixes: m.suffixes, description: m.description });
  }
  
  // UAD
  if (navigator.userAgentData) {
    out.uad = {
      brands: navigator.userAgentData.brands,
      mobile: navigator.userAgentData.mobile,
      platform: navigator.userAgentData.platform,
    };
    try {
      const hints = await navigator.userAgentData.getHighEntropyValues([
        "architecture", "bitness", "model", "platformVersion", "uaFullVersion", "fullVersionList", "wow64"
      ]);
      out.uadHints = hints;
    } catch(e) { out.uadHints = { error: e.message }; }
  }
  
  // Screen
  out.screen = {
    width: screen.width,
    height: screen.height,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    availLeft: screen.availLeft,
    availTop: screen.availTop,
    colorDepth: screen.colorDepth,
    pixelDepth: screen.pixelDepth,
    orientation: { angle: screen.orientation.angle, type: screen.orientation.type },
    isExtended: screen.isExtended,
  };
  
  // Window dimensions
  out.window = {
    devicePixelRatio: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
  };
  
  // performance.memory
  if (performance.memory) {
    out.memory = {
      jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
      totalJSHeapSize: performance.memory.totalJSHeapSize,
      usedJSHeapSize: performance.memory.usedJSHeapSize,
    };
  }
  
  // chrome object
  out.chromeKeys = window.chrome ? Object.keys(window.chrome) : null;
  if (window.chrome && window.chrome.runtime) {
    out.chromeRuntime = {
      keys: Object.keys(window.chrome.runtime),
      id: window.chrome.runtime.id,
    };
  }
  if (window.chrome && window.chrome.loadTimes) {
    try {
      const lt = window.chrome.loadTimes();
      out.chromeLoadTimes = lt;
    } catch(e) { out.chromeLoadTimes = {error: e.message}; }
  }
  
  // WebGL vendor/renderer via UNMASKED
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl");
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (ext) {
      out.webglUnmaskedVendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
      out.webglUnmaskedRenderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    }
    out.webglVendor = gl.getParameter(gl.VENDOR);
    out.webglRenderer = gl.getParameter(gl.RENDERER);
    out.webglVersion = gl.getParameter(gl.VERSION);
    out.webglShading = gl.getParameter(gl.SHADING_LANGUAGE_VERSION);
    const ps = gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS);
    out.webglMaxVertexUniforms = ps;
  } catch(e) { out.webglError = e.message; }
  
  // navigator.connection
  if (navigator.connection) {
    out.connection = {
      effectiveType: navigator.connection.effectiveType,
      rtt: navigator.connection.rtt,
      downlink: navigator.connection.downlink,
      saveData: navigator.connection.saveData,
      type: navigator.connection.type,
    };
  }
  
  // window.chrome.app (Chrome-only)
  if (window.chrome && window.chrome.app) {
    out.chromeApp = {
      keys: Object.keys(window.chrome.app),
      isInstalled: window.chrome.app.isInstalled,
      getDetailsStr: window.chrome.app.getDetails ? String(window.chrome.app.getDetails) : null,
    };
  }
  
  // Intl
  try {
    out.intl = {
      locale: new Intl.DateTimeFormat().resolvedOptions().locale,
      timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      calendar: new Intl.DateTimeFormat().resolvedOptions().calendar,
      numberingSystem: new Intl.DateTimeFormat().resolvedOptions().numberingSystem,
    };
  } catch(e) {}
  
  // Notification
  out.notificationPermission = typeof Notification !== "undefined" ? Notification.permission : null;
  
  // mediaDevices
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    out.mediaDevices = devs.map(d => ({ kind: d.kind, label: d.label, deviceId: d.deviceId }));
  } catch(e) { out.mediaDevicesError = e.message; }
  
  // AudioContext sampleRate
  try {
    const ctx = new AudioContext();
    out.audioSampleRate = ctx.sampleRate;
    out.audioBaseLatency = ctx.baseLatency;
    out.audioOutputLatency = ctx.outputLatency;
    out.audioDestinationMaxChannelCount = ctx.destination.maxChannelCount;
    ctx.close();
  } catch(e) { out.audioError = e.message; }
  
  // document
  out.docURL = document.URL;
  out.docCookie = document.cookie;
  out.docReferrer = document.referrer;
  
  return out;
});

console.log(JSON.stringify(fp, null, 2));
await browser.close();
