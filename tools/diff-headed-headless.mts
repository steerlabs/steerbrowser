/**
 * Compare a suite of headless-detection signals between headed and
 * headless Chrome. DataDome's bv auto-verify likely checks several of
 * these; finding which ones flip will tell us what to spoof.
 */
import puppeteer from "puppeteer";

const EXPR = `(async () => ({
  ua: navigator.userAgent,
  webdriver: navigator.webdriver,
  plugins_length: navigator.plugins.length,
  languages: navigator.languages,
  hardwareConcurrency: navigator.hardwareConcurrency,
  deviceMemory: navigator.deviceMemory,
  maxTouchPoints: navigator.maxTouchPoints,
  screen: {
    width: screen.width, height: screen.height,
    availWidth: screen.availWidth, availHeight: screen.availHeight,
    availLeft: screen.availLeft, availTop: screen.availTop,
    colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth,
    orientation_type: screen.orientation ? screen.orientation.type : null,
  },
  window: {
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    outerWidth: window.outerWidth, outerHeight: window.outerHeight,
    devicePixelRatio: window.devicePixelRatio,
    scrollX: window.scrollX, scrollY: window.scrollY,
    screenX: window.screenX, screenY: window.screenY,
  },
  doc: {
    hasFocus: document.hasFocus(),
    hidden: document.hidden,
    visibilityState: document.visibilityState,
    readyState: document.readyState,
  },
  chrome_runtime: typeof chrome !== 'undefined' && chrome.runtime ? Object.keys(chrome.runtime).slice(0, 20) : null,
  chrome_csi: typeof chrome !== 'undefined' && typeof chrome.csi === 'function',
  chrome_loadTimes: typeof chrome !== 'undefined' && typeof chrome.loadTimes === 'function',
  chrome_app_keys: typeof chrome !== 'undefined' && chrome.app ? Object.keys(chrome.app) : null,
  permissions_notif: await (async () => {
    try { const p = await navigator.permissions.query({name: 'notifications'}); return p.state; }
    catch (e) { return String(e).slice(0, 60); }
  })(),
  battery: typeof navigator.getBattery === 'function' ? await navigator.getBattery().then(b => ({
    charging: b.charging, level: b.level, chargingTime: b.chargingTime, dischargingTime: b.dischargingTime,
  })).catch(e => String(e).slice(0, 60)) : null,
  mediaDevices_count: await navigator.mediaDevices.enumerateDevices().then(d => d.length).catch(() => -1),
  webgl_vendor: (() => {
    try {
      const c = document.createElement('canvas').getContext('webgl');
      const ext = c.getExtension('WEBGL_debug_renderer_info');
      return { vendor: c.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: c.getParameter(ext.UNMASKED_RENDERER_WEBGL) };
    } catch (e) { return String(e).slice(0, 60); }
  })(),
  canvas_dataurl_head: (() => {
    try {
      const c = document.createElement('canvas');
      c.width = 50; c.height = 50;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#F00'; ctx.fillRect(0, 0, 50, 50);
      return c.toDataURL().slice(0, 60);
    } catch (e) { return String(e).slice(0, 60); }
  })(),
}))()`;

async function run(label: string, headless: any) {
  const browser = await puppeteer.launch({
    headless,
    args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });
  const page = await browser.newPage();
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded" });
  const out = await page.evaluate(EXPR);
  await browser.close();
  console.log(`\n=== ${label} ===`);
  console.log(JSON.stringify(out, null, 2));
  return out;
}

const headed = await run("HEADED", false);
const headless = await run("HEADLESS", "new");
process.exit(0);
