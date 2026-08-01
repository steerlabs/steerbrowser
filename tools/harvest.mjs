#!/usr/bin/env node
/**
 * Harvest real Chrome browser signals and save as fingerprint profile.
 * Run: node tools/harvest.mjs
 */
import puppeteer from "puppeteer";
import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "..", "src", "fingerprint", "profiles");

const COMMON_FONTS = [
  "Arial", "Arial Black", "Comic Sans MS", "Courier New", "Georgia",
  "Helvetica", "Impact", "Lucida Sans Unicode", "Open Sans", "Palatino",
  "Roboto", "Segoe UI", "Tahoma", "Times New Roman", "Trebuchet MS",
  "Ubuntu", "Verdana",
];

const CANVAS_TEXT = "Cwm fjordbank glyphs vext quiz";

async function harvest() {
  console.log("Launching Chrome...");
  const browser = await puppeteer.launch({
    headless: false,
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--window-size=1920,1080",
    ],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080 });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });
  await page.goto("about:blank", { waitUntil: "domcontentloaded" });

  console.log("Collecting signals...");
  const signals = await page.evaluate(async (fonts, canvasText) => {
    // Canvas fingerprint
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 50;
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = "top";
    ctx.font = "14px Arial";
    ctx.fillStyle = "#f60";
    ctx.fillRect(125, 1, 62, 20);
    ctx.fillStyle = "#069";
    ctx.fillText(canvasText, 2, 15);
    ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
    ctx.fillText(canvasText, 4, 17);
    ctx.strokeStyle = "rgb(120, 186, 176)";
    ctx.beginPath();
    ctx.arc(100, 10, 6, 0, Math.PI);
    ctx.arc(90, 20, 4, 0, Math.PI * 1.8);
    ctx.fill();
    ctx.stroke();
    const canvasDataUrl = canvas.toDataURL();

    // Winding test
    ctx.beginPath();
    ctx.rect(0, 0, 10, 10);
    ctx.rect(2, 2, 6, 6);
    const winding = !ctx.isPointInPath(5, 5, "evenodd");

    // WebGL
    const glCanvas = document.createElement("canvas");
    const gl = glCanvas.getContext("webgl") || glCanvas.getContext("webgl2");
    let webglVendor = "", webglRenderer = "";
    const webglExtensions = [];
    const webglParameters = {};
    if (gl) {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        webglVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || "";
        webglRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "";
      }
      webglExtensions.push(...(gl.getSupportedExtensions() || []));
      for (const key of [0x1f00, 0x1f01, 0x1f02, 0x8b8c, 0x0d33, 0x851c, 0x8869, 0x8872]) {
        try { webglParameters[key] = gl.getParameter(key); } catch {}
      }
    }

    // Audio fingerprint
    let audioFingerprint = 0;
    try {
      const actx = new OfflineAudioContext(1, 44100, 44100);
      const osc = actx.createOscillator();
      const comp = actx.createDynamicsCompressor();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(10000, actx.currentTime);
      comp.threshold.value = -50;
      comp.knee.value = 40;
      comp.ratio.value = 12;
      comp.attack.value = 0;
      comp.release.value = 0.25;
      osc.connect(comp);
      comp.connect(actx.destination);
      osc.start(0);
      const buf = await actx.startRendering();
      const data = buf.getChannelData(0);
      let hash = 0;
      for (let i = 4500; i < 5000 && i < data.length; i++) {
        hash = (hash * 31 + Math.floor(Math.abs(data[i]) * 1000000)) >>> 0;
      }
      audioFingerprint = Number((hash / 100000).toFixed(12));
    } catch {}

    // Font detection
    const detectedFonts = [];
    const fctx = document.createElement("canvas").getContext("2d");
    if (fctx) {
      const bases = ["monospace", "sans-serif", "serif"];
      const baseWidths = {};
      for (const b of bases) {
        fctx.font = `72px ${b}`;
        baseWidths[b] = fctx.measureText("mmmmmmmmmmlli").width;
      }
      for (const font of fonts) {
        for (const b of bases) {
          fctx.font = `72px "${font}", ${b}`;
          if (fctx.measureText("mmmmmmmmmmlli").width !== baseWidths[b]) {
            detectedFonts.push(font);
            break;
          }
        }
      }
    }

    // Navigator/UA data
    const uad = navigator.userAgentData;
    const brands = uad?.brands?.map(b => ({ brand: b.brand, version: b.version })) || [];

    // Storage
    let storageQuota = null;
    try { storageQuota = (await navigator.storage.estimate()).quota; } catch {}

    // Media devices
    let mediaGroupId = null;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (devices.length > 0) mediaGroupId = devices[0].groupId;
    } catch {}

    return {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      vendor: navigator.vendor,
      languages: Array.from(navigator.languages),
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory || 8,
      screen: {
        width: screen.width,
        height: screen.height,
        availHeight: screen.availHeight,
        colorDepth: screen.colorDepth,
      },
      dpr: window.devicePixelRatio,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      canvas: { dataUrl: canvasDataUrl, winding },
      webgl: { vendor: webglVendor, renderer: webglRenderer, extensions: webglExtensions, parameters: webglParameters },
      audio: { fingerprint: audioFingerprint },
      fonts: detectedFonts,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      brands,
      mobile: uad?.mobile ?? false,
      uaPlatform: uad?.platform || navigator.platform,
      storageQuota,
      mediaGroupId,
    };
  }, COMMON_FONTS, CANVAS_TEXT);

  await browser.close();
  return signals;
}

async function main() {
  const raw = await harvest();

  // Build Chrome version from UA
  const chromeVer = raw.userAgent.match(/Chrome\/(\d+)/)?.[1] || "146";

  // Build Sec-Ch-Ua
  const secChUa = raw.brands.length > 0
    ? raw.brands.map(b => `"${b.brand}";v="${b.version}"`).join(", ")
    : `"Chromium";v="${chromeVer}", "Google Chrome";v="${chromeVer}", "Not?A_Brand";v="99"`;

  // Determine platform label
  const platformLabel = raw.platform.includes("Mac") ? "macOS" :
                        raw.platform.includes("Win") ? "Windows" :
                        raw.platform.includes("Linux") ? "Linux" : raw.platform;

  const profile = {
    id: `harvested-${platformLabel.toLowerCase()}-chrome-${chromeVer}-${Date.now()}`,
    userAgent: raw.userAgent,
    platform: raw.platform,
    vendor: raw.vendor,
    languages: raw.languages,
    cpuCores: raw.hardwareConcurrency,
    deviceMemory: raw.deviceMemory,
    screen: {
      width: raw.screen.width,
      height: raw.screen.height,
      availHeight: raw.screen.availHeight,
      dpr: raw.dpr,
      colorDepth: raw.screen.colorDepth,
    },
    secChUa,
    secChUaMobile: raw.mobile ? "?1" : "?0",
    secChUaPlatform: `"${raw.uaPlatform}"`,
    mediaGroupId: raw.mediaGroupId || "a1b2c3d4e5f6",
    storageQuota: raw.storageQuota || 10737418240,
    timezone: raw.timezone,
    webgl: raw.webgl,
    canvas: raw.canvas,
    audio: raw.audio,
  };

  await mkdir(OUTPUT_DIR, { recursive: true });
  const outPath = join(OUTPUT_DIR, `${profile.id}.json`);
  await writeFile(outPath, JSON.stringify(profile, null, 2));
  console.log(`\nProfile saved: ${outPath}`);
  console.log(`  UA: ${profile.userAgent.substring(0, 80)}`);
  console.log(`  Platform: ${profile.platform}`);
  console.log(`  Screen: ${profile.screen.width}x${profile.screen.height} @${profile.screen.dpr}x`);
  console.log(`  WebGL: ${profile.webgl.renderer.substring(0, 60)}`);
  console.log(`  Canvas: ${profile.canvas.dataUrl.substring(0, 50)}...`);
  console.log(`  Audio: ${profile.audio.fingerprint}`);
  console.log(`  Fonts: ${raw.fonts.length} detected`);
  console.log(`  Timezone: ${profile.timezone}`);
}

main().catch(e => { console.error("Error:", e.message); process.exit(1); });
