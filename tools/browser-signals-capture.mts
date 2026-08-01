/**
 * Browser-signal capture payload + dual-runner helpers.
 *
 * Runs the SAME JS expression against two runtimes:
 *   A. The real patched Chromium via chromium-bridge (the oracle).
 *   B. Our happy-dom stack via renderPage().
 *
 * Each returns a structured signal bundle. The diff-browser-signals.mts
 * tool field-compares them and surfaces discrepancies that anti-bot
 * fingerprinters key off.
 *
 * Guideline for extending the expression:
 *   - Every read MUST be wrapped in a try/catch that produces either a
 *     primitive/array/object value OR a string like `ERR: <message>`.
 *     The diff report treats "ERR:" prefixes as distinct from real values.
 *   - Return shape is JSON-friendly. No functions, no DOM nodes.
 *   - Keep it all inline — the expression is wrapped in an async IIFE
 *     by both runners; `return` sends the value back.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

// The single source of truth for what signals we compare. Kept inline
// so it runs verbatim in both runtimes. Only JSON-safe values allowed
// in the return shape.
export const SIGNAL_CAPTURE_EXPRESSION = `
  const out = {};

  function safe(fn) {
    try { const v = fn(); return v === undefined ? "(undefined)" : v; }
    catch (e) { return "ERR: " + (e && e.message ? e.message : String(e)); }
  }

  // ============ navigator ============
  const nav = (typeof navigator !== "undefined" ? navigator : {});
  out.navigator = {
    userAgent: safe(() => nav.userAgent),
    appVersion: safe(() => nav.appVersion),
    platform: safe(() => nav.platform),
    vendor: safe(() => nav.vendor),
    vendorSub: safe(() => nav.vendorSub),
    product: safe(() => nav.product),
    productSub: safe(() => nav.productSub),
    oscpu: safe(() => nav.oscpu),
    language: safe(() => nav.language),
    languages: safe(() => [...(nav.languages || [])]),
    hardwareConcurrency: safe(() => nav.hardwareConcurrency),
    deviceMemory: safe(() => nav.deviceMemory),
    maxTouchPoints: safe(() => nav.maxTouchPoints),
    cookieEnabled: safe(() => nav.cookieEnabled),
    doNotTrack: safe(() => nav.doNotTrack),
    webdriver: safe(() => nav.webdriver),
    pdfViewerEnabled: safe(() => nav.pdfViewerEnabled),
    onLine: safe(() => nav.onLine),
  };

  // ============ userAgentData ============
  out.userAgentData = safe(() => {
    if (!nav.userAgentData) return null;
    return {
      brands: [...(nav.userAgentData.brands || [])],
      mobile: nav.userAgentData.mobile,
      platform: nav.userAgentData.platform,
    };
  });

  out.userAgentDataHighEntropy = await (async () => {
    try {
      if (!nav.userAgentData?.getHighEntropyValues) return "(missing)";
      const v = await nav.userAgentData.getHighEntropyValues([
        "architecture", "bitness", "model", "platformVersion",
        "uaFullVersion", "fullVersionList", "wow64", "formFactor",
      ]);
      return v;
    } catch (e) {
      return "ERR: " + (e && e.message ? e.message : String(e));
    }
  })();

  // ============ plugins / mimeTypes ============
  out.plugins = safe(() => {
    if (!nav.plugins) return null;
    const list = [];
    for (let i = 0; i < nav.plugins.length; i++) {
      const p = nav.plugins[i];
      list.push({
        name: p?.name ?? null,
        description: p?.description ?? null,
        filename: p?.filename ?? null,
        mimeCount: p?.length ?? 0,
      });
    }
    return list;
  });
  out.mimeTypes = safe(() => {
    if (!nav.mimeTypes) return null;
    const list = [];
    for (let i = 0; i < nav.mimeTypes.length; i++) {
      const m = nav.mimeTypes[i];
      list.push({ type: m?.type ?? null, suffixes: m?.suffixes ?? null, description: m?.description ?? null });
    }
    return list;
  });

  // ============ screen / window ============
  out.screen = safe(() => ({
    width: screen.width,
    height: screen.height,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    colorDepth: screen.colorDepth,
    pixelDepth: screen.pixelDepth,
    orientation: screen.orientation ? { type: screen.orientation.type, angle: screen.orientation.angle } : null,
  }));
  out.window = safe(() => ({
    outerWidth, outerHeight, innerWidth, innerHeight,
    devicePixelRatio,
    historyLength: history.length,
  }));

  // ============ matchMedia visual queries ============
  const mm = (q) => safe(() => (typeof matchMedia === "function" ? matchMedia(q).matches : null));
  out.matchMedia = {
    "prefers-color-scheme: dark": mm("(prefers-color-scheme: dark)"),
    "prefers-reduced-motion": mm("(prefers-reduced-motion: reduce)"),
    "color-gamut: p3": mm("(color-gamut: p3)"),
    "color-gamut: rec2020": mm("(color-gamut: rec2020)"),
    "dynamic-range: high": mm("(dynamic-range: high)"),
    "min-resolution: 2dppx": mm("(min-resolution: 2dppx)"),
    "forced-colors: active": mm("(forced-colors: active)"),
    "pointer: fine": mm("(pointer: fine)"),
    "hover: hover": mm("(hover: hover)"),
  };

  // ============ chrome.* surface ============
  const chrome = (typeof window !== "undefined" ? window.chrome : undefined);
  out.chrome = safe(() => {
    if (!chrome) return null;
    const keys = Object.keys(chrome);
    return {
      present: true,
      keys,
      runtimeType: typeof chrome.runtime,
      runtimeKeys: chrome.runtime ? Object.keys(chrome.runtime) : null,
      csiType: typeof chrome.csi,
      loadTimesType: typeof chrome.loadTimes,
      appType: typeof chrome.app,
    };
  });
  out.chromeLoadTimes = safe(() => {
    if (!chrome?.loadTimes) return null;
    const t = chrome.loadTimes();
    if (!t) return null;
    return {
      keys: Object.keys(t),
      // include the order-dependent numeric fields; their relative order
      // is what detectors check (startLoadTime <= commitLoadTime <=
      // finishDocumentLoadTime <= finishLoadTime).
      requestTime: t.requestTime,
      startLoadTime: t.startLoadTime,
      commitLoadTime: t.commitLoadTime,
      finishDocumentLoadTime: t.finishDocumentLoadTime,
      finishLoadTime: t.finishLoadTime,
      firstPaintTime: t.firstPaintTime,
      firstPaintAfterLoadTime: t.firstPaintAfterLoadTime,
      navigationType: t.navigationType,
      wasFetchedViaSpdy: t.wasFetchedViaSpdy,
      wasNpnNegotiated: t.wasNpnNegotiated,
      npnNegotiatedProtocol: t.npnNegotiatedProtocol,
      wasAlternateProtocolAvailable: t.wasAlternateProtocolAvailable,
      connectionInfo: t.connectionInfo,
    };
  });

  // ============ WebGL (webgl + webgl2) ============
  async function probeGL(kind) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 16; canvas.height = 16;
      const gl = canvas.getContext(kind);
      if (!gl) return { supported: false };
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      const params = {};
      const get = (n) => { try { return gl.getParameter(gl[n]); } catch (e) { return "ERR: " + e.message; } };
      params.VENDOR = get("VENDOR");
      params.RENDERER = get("RENDERER");
      params.VERSION = get("VERSION");
      params.SHADING_LANGUAGE_VERSION = get("SHADING_LANGUAGE_VERSION");
      params.MAX_TEXTURE_SIZE = get("MAX_TEXTURE_SIZE");
      params.MAX_VERTEX_ATTRIBS = get("MAX_VERTEX_ATTRIBS");
      params.MAX_TEXTURE_IMAGE_UNITS = get("MAX_TEXTURE_IMAGE_UNITS");
      params.MAX_VERTEX_UNIFORM_VECTORS = get("MAX_VERTEX_UNIFORM_VECTORS");
      params.MAX_FRAGMENT_UNIFORM_VECTORS = get("MAX_FRAGMENT_UNIFORM_VECTORS");
      params.MAX_VARYING_VECTORS = get("MAX_VARYING_VECTORS");
      params.MAX_VIEWPORT_DIMS = (function () { try { return Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) || []); } catch (e) { return "ERR: " + e.message; } })();
      params.MAX_RENDERBUFFER_SIZE = get("MAX_RENDERBUFFER_SIZE");
      params.MAX_CUBE_MAP_TEXTURE_SIZE = get("MAX_CUBE_MAP_TEXTURE_SIZE");
      params.SAMPLES = get("SAMPLES");
      params.SAMPLE_BUFFERS = get("SAMPLE_BUFFERS");
      params.ALIASED_LINE_WIDTH_RANGE = (function () { try { return Array.from(gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE) || []); } catch (e) { return "ERR: " + e.message; } })();
      params.ALIASED_POINT_SIZE_RANGE = (function () { try { return Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) || []); } catch (e) { return "ERR: " + e.message; } })();
      const UNMASKED_VENDOR = ext ? (function () { try { return gl.getParameter(ext.UNMASKED_VENDOR_WEBGL); } catch (e) { return "ERR: " + e.message; } })() : null;
      const UNMASKED_RENDERER = ext ? (function () { try { return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL); } catch (e) { return "ERR: " + e.message; } })() : null;
      const attrs = (function () { try { return gl.getContextAttributes(); } catch (e) { return null; } })();
      const extensions = (function () { try { return (gl.getSupportedExtensions() || []).slice(0, 100); } catch (e) { return null; } })();
      return { supported: true, params, UNMASKED_VENDOR, UNMASKED_RENDERER, attrs, extensions };
    } catch (e) {
      return { supported: false, error: (e && e.message) || String(e) };
    }
  }
  out.webgl = await probeGL("webgl");
  out.webgl2 = await probeGL("webgl2");

  // ============ WebGPU ============
  out.webgpu = await (async () => {
    try {
      if (!nav.gpu) return { supported: false };
      const adapter = await nav.gpu.requestAdapter();
      if (!adapter) return { supported: true, adapter: null };
      const info = adapter.info ?? (await adapter.requestAdapterInfo?.());
      const features = [...(adapter.features || [])];
      const limits = {};
      try {
        for (const [k, v] of Object.entries(adapter.limits || {})) limits[k] = v;
      } catch (e) {}
      return {
        supported: true,
        info: info ? {
          vendor: info.vendor,
          architecture: info.architecture,
          device: info.device,
          description: info.description,
          keys: Object.keys(info).sort(),
        } : null,
        features: features.sort(),
        limitCount: Object.keys(limits).length,
        selectLimits: {
          maxTextureDimension2D: limits.maxTextureDimension2D,
          maxBindGroups: limits.maxBindGroups,
          maxComputeWorkgroupSizeX: limits.maxComputeWorkgroupSizeX,
        },
      };
    } catch (e) {
      return { supported: "(threw)", error: (e && e.message) || String(e) };
    }
  })();

  // ============ canvas 2d fingerprint ============
  out.canvas2d = safe(() => {
    const c = document.createElement("canvas");
    c.width = 200; c.height = 60;
    const g = c.getContext("2d");
    if (!g) return { supported: false };
    g.textBaseline = "top";
    g.font = "14px 'Arial'";
    g.fillStyle = "#f60";
    g.fillRect(125, 1, 62, 20);
    g.fillStyle = "#069";
    g.fillText("CwM!nöé", 2, 15);
    g.fillStyle = "rgba(102, 204, 0, 0.7)";
    g.fillText("CwM!nöé", 4, 17);
    const url = c.toDataURL();
    // Cheap hash so we can just compare strings.
    let h = 0;
    for (let i = 0; i < url.length; i++) { h = ((h << 5) - h + url.charCodeAt(i)) | 0; }
    return { supported: true, urlLength: url.length, sampleHash: h, urlHead: url.slice(0, 80) };
  });

  // ============ audio ============
  out.audioContext = safe(() => {
    try {
      const Ctor = (typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext));
      if (!Ctor) return { supported: false };
      const ctx = new Ctor();
      const result = {
        supported: true,
        sampleRate: ctx.sampleRate,
        baseLatency: ctx.baseLatency,
        outputLatency: ctx.outputLatency,
        state: ctx.state,
        destinationChannelCount: ctx.destination?.channelCount,
        destinationMaxChannelCount: ctx.destination?.maxChannelCount,
      };
      try { ctx.close(); } catch (_) {}
      return result;
    } catch (e) {
      return { supported: false, error: e.message };
    }
  });

  // ============ speechSynthesis ============
  out.speechSynthesis = safe(() => {
    if (typeof speechSynthesis === "undefined") return { supported: false };
    const voices = speechSynthesis.getVoices?.() || [];
    return {
      supported: true,
      voiceCount: voices.length,
      firstFew: voices.slice(0, 5).map((v) => ({ name: v.name, lang: v.lang, localService: v.localService, default: v.default })),
    };
  });

  // ============ mediaDevices / permissions ============
  out.mediaDevices = await (async () => {
    try {
      if (!nav.mediaDevices?.enumerateDevices) return { supported: false };
      const list = await nav.mediaDevices.enumerateDevices();
      return { supported: true, devices: list.map(d => ({ kind: d.kind, deviceId: d.deviceId, label: d.label, groupId: d.groupId })) };
    } catch (e) { return { supported: "(threw)", error: e.message }; }
  })();
  out.permissions = await (async () => {
    const names = ["geolocation","notifications","camera","microphone","background-sync","midi","accelerometer","gyroscope","magnetometer","clipboard-write"];
    const result = {};
    for (const n of names) {
      try {
        const p = await nav.permissions.query({ name: n });
        result[n] = p?.state;
      } catch (e) { result[n] = "ERR: " + e.message; }
    }
    return result;
  })();

  // ============ timing precision ============
  out.timing = safe(() => {
    const samples = [];
    for (let i = 0; i < 10; i++) samples.push(performance.now());
    const deltas = [];
    for (let i = 1; i < samples.length; i++) deltas.push(samples[i] - samples[i-1]);
    return {
      performanceType: typeof performance,
      timeOriginPresent: typeof performance.timeOrigin === "number",
      nowPrecisionSample: samples[0],
      deltas,
      minPositiveDelta: Math.min(...deltas.filter(d => d > 0)),
    };
  });

  // ============ realm signals ============
  out.realm = safe(() => ({
    isSecureContext: typeof isSecureContext !== "undefined" ? isSecureContext : null,
    documentURL: document.URL,
    documentReadyState: document.readyState,
    documentVisibilityState: document.visibilityState,
    locationHref: location.href,
    windowName: window.name,
    crossOriginIsolated: typeof crossOriginIsolated !== "undefined" ? crossOriginIsolated : null,
  }));

  // ============ global presence checks ============
  out.globals = safe(() => {
    const keys = ["Notification","BroadcastChannel","ServiceWorker","SharedWorker","USB","Bluetooth","Serial","HID","NFC","Accelerometer","Gyroscope","Magnetometer","SpeechRecognition","webkitSpeechRecognition","OffscreenCanvas","SharedArrayBuffer","Atomics","ReadableStream","WebAssembly","WritableStream","WebTransport","TextDecoderStream","TextEncoderStream","structuredClone","queueMicrotask","requestIdleCallback"];
    const present = {};
    for (const k of keys) {
      try { present[k] = typeof globalThis[k] !== "undefined"; } catch (e) { present[k] = "ERR"; }
    }
    return present;
  });

  // =====================================================================
  // ADDITIONAL surfaces (expanded 2026-04-22+). Each block captures a
  // family of signals detectors specifically key off. Keep every read
  // wrapped in safe() so a throw in one surface never aborts the whole
  // capture.
  // =====================================================================

  // ============ anti-detect shape tests ============
  // Detectors (sannysoft / creepjs / fingerprintjs / DataDome plv2)
  // look at the DESCRIPTOR shape of specific properties — not just
  // their values. webdriver, for instance, must be a non-enumerable
  // GETTER on Navigator.prototype whose getter stringifies as native.
  // Any of:
  //   - property missing entirely (Chrome 88 and below)
  //   - own-property with value false (puppeteer default)
  //   - getter whose toString doesn't say [native code]
  //   - configurable:false (detectors try to redefine; if they can't,
  //     they know we're not wrapped)
  // ... is a tell.
  function describeDescriptor(obj, prop) {
    const d = Object.getOwnPropertyDescriptor(obj, prop);
    if (!d) return null;
    return {
      hasValue: "value" in d,
      valueType: "value" in d ? typeof d.value : null,
      hasGetter: typeof d.get === "function",
      hasSetter: typeof d.set === "function",
      getterNative: d.get ? /\\[native code\\]/.test(d.get.toString()) : null,
      getterName: d.get?.name ?? null,
      enumerable: d.enumerable,
      configurable: d.configurable,
      writable: d.writable,
    };
  }
  out.antiDetectShape = safe(() => ({
    webdriverOwn: describeDescriptor(Object.getPrototypeOf(navigator), "webdriver"),
    webdriverValue: (function () { try { return nav.webdriver; } catch (e) { return "ERR: " + e.message; } })(),
    chromeOnWindow: describeDescriptor(window, "chrome"),
    navigatorOnWindow: describeDescriptor(window, "navigator"),
    documentOnWindow: describeDescriptor(window, "document"),
    locationOnWindow: describeDescriptor(window, "location"),
    // Chrome marks several Location attributes as [Unforgeable] in IDL,
    // which compiles to INSTANCE-level accessors in V8 — not prototype
    // methods. A Location whose 'href' lives on the prototype is
    // automated-browser shape.
    locationHrefOwn: describeDescriptor(location, "href"),
    locationOriginOwn: describeDescriptor(location, "origin"),
    locationProtocolOwn: describeDescriptor(location, "protocol"),
    locationHostOwn: describeDescriptor(location, "host"),
    // Chrome has chrome.* as an own property of window, enumerable:true,
    // writable:true, configurable:true (standard data prop with object
    // value). Many frameworks deviate.
  }));

  // ============ prototype enumeration ============
  // Order AND contents of Object.getOwnPropertyNames(Proto) matter.
  // Detectors hash these lists and compare to a known-good Chrome set.
  function protoNames(ctor) {
    if (!ctor?.prototype) return null;
    return Object.getOwnPropertyNames(ctor.prototype);
  }
  out.protoEnumeration = safe(() => ({
    Navigator: protoNames(window.Navigator),
    Window: protoNames(window.Window)?.slice(0, 120),
    Document: protoNames(window.Document)?.slice(0, 120),
    HTMLDocument: protoNames(window.HTMLDocument),
    Element: protoNames(window.Element)?.slice(0, 80),
    HTMLElement: protoNames(window.HTMLElement)?.slice(0, 80),
    HTMLCanvasElement: protoNames(window.HTMLCanvasElement),
    HTMLInputElement: protoNames(window.HTMLInputElement)?.slice(0, 80),
    HTMLIFrameElement: protoNames(window.HTMLIFrameElement)?.slice(0, 80),
    Location: protoNames(window.Location),
    History: protoNames(window.History),
    Screen: protoNames(window.Screen),
    Event: protoNames(window.Event),
    MouseEvent: protoNames(window.MouseEvent),
    KeyboardEvent: protoNames(window.KeyboardEvent),
    Performance: protoNames(window.Performance),
    PerformanceEntry: protoNames(window.PerformanceEntry),
    CSSStyleDeclaration: protoNames(window.CSSStyleDeclaration)?.slice(0, 80),
    WebGLRenderingContext: protoNames(window.WebGLRenderingContext)?.slice(0, 120),
    WebGL2RenderingContext: protoNames(window.WebGL2RenderingContext)?.slice(0, 120),
  }));

  // ============ for...in enumeration order on navigator ============
  // Chrome's for-in loop on navigator returns prototype-chain members
  // in a specific order. happy-dom's enumeration differs.
  out.navigatorForIn = safe(() => {
    const keys = [];
    for (const k in nav) keys.push(k);
    return keys.slice(0, 80);
  });

  // ============ Function.prototype.toString on key natives ============
  // Every method detectors probe has a specific toString form:
  //   function name() { [native code] }
  // Polyfills or wrapper functions say something else. We check a
  // broad set so one missing-patch shows up as a specific row in the
  // diff.
  function toStr(fn) {
    if (typeof fn !== "function") return "(not a function)";
    try { return fn.toString(); } catch (e) { return "ERR: " + e.message; }
  }
  out.functionToString = safe(() => ({
    fetch: toStr(window.fetch),
    setTimeout: toStr(window.setTimeout),
    setInterval: toStr(window.setInterval),
    queueMicrotask: toStr(window.queueMicrotask),
    atob: toStr(window.atob),
    btoa: toStr(window.btoa),
    alert: toStr(window.alert),
    addEventListener: toStr(window.addEventListener),
    postMessage: toStr(window.postMessage),
    // Accessors from prototypes — the getter itself should be native.
    navigatorUserAgentGetter: toStr(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), "userAgent")?.get),
    navigatorPluginsGetter: toStr(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), "plugins")?.get),
    navigatorWebdriverGetter: toStr(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), "webdriver")?.get),
    documentCookieGetter: toStr(Object.getOwnPropertyDescriptor(Document.prototype, "cookie")?.get),
    // HTMLCanvasElement.prototype.getContext is a high-traffic surface.
    canvasGetContext: toStr(HTMLCanvasElement.prototype.getContext),
    canvasToDataURL: toStr(HTMLCanvasElement.prototype.toDataURL),
    canvasToBlob: toStr(HTMLCanvasElement.prototype.toBlob),
    // Screen getters — detectors check individual property getters.
    screenWidthGetter: toStr(Object.getOwnPropertyDescriptor(Screen.prototype, "width")?.get),
    screenColorDepthGetter: toStr(Object.getOwnPropertyDescriptor(Screen.prototype, "colorDepth")?.get),
    // Performance / timing
    performanceNow: toStr(window.performance?.now),
    // Chrome-specific
    chromeLoadTimes: toStr((window.chrome || {}).loadTimes),
    chromeCsi: toStr((window.chrome || {}).csi),
  }));

  // ============ error stack format ============
  // Chrome's error.stack format is VERY specific:
  //   Error\\n    at <fn> (<url>:<line>:<col>)\\n    at ...
  // V8 stack traces start with "Error" or "<ErrorType>: message".
  // Others have function names differently. Detectors check exact
  // format + line/col presence.
  out.errorStack = safe(() => {
    function hexNormalize(s) {
      if (typeof s !== "string") return null;
      // Replace long runs of hex/digits with placeholder so two capture
      // runs can be compared without perfect-match noise from session-
      // specific URLs / line numbers. Leaves format intact.
      return s.replace(/\\bhttps?:\\/\\/[^\\s]+/g, "<URL>")
              .replace(/:\\d+(:\\d+)?/g, ":<N>:<N>")
              .split("\\n").slice(0, 6).join("\\n");
    }
    const result = {};
    try {
      function f1() { throw new Error("probe1"); }
      try { f1(); } catch (e) { result.nested = { name: e.name, message: e.message, stackRaw: e.stack, stackNormalized: hexNormalize(e.stack) }; }
    } catch (e) {}
    try {
      throw new TypeError("probe2");
    } catch (e) { result.typeError = { name: e.name, stackHead: hexNormalize(e.stack) }; }
    try {
      const arrowFn = () => { throw new RangeError("probe3"); };
      try { arrowFn(); } catch (e) { result.arrow = { stackHead: hexNormalize(e.stack) }; }
    } catch (e) {}
    try {
      // Error.captureStackTrace is a V8-specific API — exists in Chrome.
      result.captureStackTraceExists = typeof Error.captureStackTrace === "function";
      result.stackTraceLimit = Error.stackTraceLimit;
    } catch (e) {}
    return result;
  });

  // ============ font metrics via measureText ============
  // Installed-font detection: detectors probe canvas measureText
  // width for a known string under each of a list of fonts. Fonts
  // that aren't installed fall back to the default font, producing
  // identical widths. The SET OF UNIQUE WIDTHS fingerprints which
  // fonts are installed.
  out.fontMetrics = safe(() => {
    const c = document.createElement("canvas");
    const g = c.getContext("2d");
    if (!g) return { supported: false };
    const fonts = [
      "Arial", "Helvetica", "Times", "Times New Roman", "Courier", "Courier New",
      "Verdana", "Tahoma", "Georgia", "Comic Sans MS", "Impact", "Palatino",
      "Lucida Console", "Monaco", "Menlo", "Cascadia Code",
      "serif", "sans-serif", "monospace", "cursive", "fantasy",
    ];
    const probe = "The quick brown fox jumps over 0123 ¡€—";
    const out2 = {};
    for (const f of fonts) {
      try {
        g.font = "16px '" + f + "'";
        const m = g.measureText(probe);
        out2[f] = {
          width: Math.round(m.width * 100) / 100,
          ascent: m.actualBoundingBoxAscent != null ? Math.round(m.actualBoundingBoxAscent * 100) / 100 : null,
          descent: m.actualBoundingBoxDescent != null ? Math.round(m.actualBoundingBoxDescent * 100) / 100 : null,
        };
      } catch (e) { out2[f] = "ERR: " + e.message; }
    }
    return out2;
  });

  // ============ OfflineAudioContext fingerprint ============
  // Detectors build a fingerprint by:
  //   1. Rendering a fixed oscillator+compressor graph at a specific
  //      sample rate for a known number of samples.
  //   2. Hashing the output float buffer.
  // The hash varies by audio DSP impl (Chrome's Blink vs Firefox vs
  // node's implementation). Our hash must match Chrome's for
  // fingerprint parity.
  out.audioOffline = await (async () => {
    try {
      const Ctor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (typeof Ctor !== "function") return { supported: false };
      const ctx = new Ctor(1, 5000, 44100);
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);
      const buf = await ctx.startRendering();
      const data = buf.getChannelData(0);
      let h = 0;
      // Summary hash over the tail (compressor steady-state).
      for (let i = 4500; i < 5000; i++) {
        const v = Math.floor(data[i] * 1e7);
        h = ((h << 5) - h + v) | 0;
      }
      return {
        supported: true,
        sampleRate: buf.sampleRate,
        length: buf.length,
        numberOfChannels: buf.numberOfChannels,
        tailHash: h,
        sample4500: data[4500],
        sample4750: data[4750],
      };
    } catch (e) {
      return { supported: "(threw)", error: e.message };
    }
  })();

  // ============ CSS.supports / document.fonts ============
  out.css = safe(() => {
    if (typeof CSS !== "object" || !CSS) return { supported: false };
    const checks = [
      "color: red",
      "display: grid",
      "display: flex",
      "aspect-ratio: 1",
      "container-type: inline-size",
      "accent-color: red",
      "color-scheme: dark light",
      "-webkit-backdrop-filter: blur(4px)",
      "text-wrap: balance",
      "view-transition-name: x",
      "font-palette: normal",
      "anchor-name: --foo",
      "scroll-timeline-name: x",
      "overlay: auto",
    ];
    const supported = {};
    for (const rule of checks) {
      try { supported[rule] = CSS.supports(rule); } catch (e) { supported[rule] = "ERR"; }
    }
    return {
      supported: true,
      CSSsupports: supported,
      paintWorkletType: typeof CSS.paintWorklet,
      escapeFn: typeof CSS.escape,
      numberFactoryType: typeof CSS.number,
      pxFactoryType: typeof CSS.px,
      registerPropertyType: typeof CSS.registerProperty,
    };
  });
  out.documentFonts = safe(() => {
    if (!document.fonts) return { supported: false };
    return {
      supported: true,
      ready: typeof document.fonts.ready?.then,
      check_16px_Arial: document.fonts.check("16px Arial"),
      check_16px_Helvetica: document.fonts.check("16px Helvetica"),
      check_16px_Emoji: document.fonts.check("16px 'Apple Color Emoji'"),
      check_16px_Unlikely: document.fonts.check("16px 'Nonexistent Font Name 47'"),
      size: document.fonts.size,
      statusType: typeof document.fonts.status,
    };
  });

  // ============ IDL attribute layout — Chrome's Unforgeable members ============
  // Chrome implements several attributes as [Unforgeable] in IDL. V8
  // compiles these to per-instance accessor descriptors rather than
  // prototype methods. happy-dom puts them on the prototype by default,
  // which is a fingerprint tell.
  out.idlLayout = safe(() => {
    const locProto = Object.getPrototypeOf(location);
    const windowLocMembers = ["href", "origin", "protocol", "host", "hostname", "port", "pathname", "search", "hash", "assign", "replace", "reload", "toString"];
    const onInstance = {};
    const onProto = {};
    for (const m of windowLocMembers) {
      onInstance[m] = Object.getOwnPropertyDescriptor(location, m) !== undefined;
      onProto[m] = Object.getOwnPropertyDescriptor(locProto, m) !== undefined;
    }
    return {
      location: { onInstance, onProto },
      // Document URL is also Unforgeable in Chrome.
      documentURLOnInstance: Object.getOwnPropertyDescriptor(document, "URL") !== undefined,
      documentURLOnProto: Object.getOwnPropertyDescriptor(Document.prototype, "URL") !== undefined,
    };
  });

  // ============ iframe cross-origin behavior ============
  // Detectors create cross-origin iframes and try to read contentWindow
  // properties. Real Chrome: postMessage/closed/length succeed;
  // location/document throw SecurityError. Our stack's behavior here
  // has been a recurring bot-detection tell.
  out.iframeAccess = safe(() => {
    const iframe = document.createElement("iframe");
    iframe.src = "about:blank";
    iframe.style.display = "none";
    document.body.appendChild(iframe);
    try {
      const cw = iframe.contentWindow;
      const cd = iframe.contentDocument;
      const readProp = (name) => {
        try { const v = cw && cw[name]; return { got: true, type: typeof v }; }
        catch (e) { return { threw: true, name: e?.name, message: (e?.message || "").slice(0, 80) }; }
      };
      return {
        contentWindowType: typeof cw,
        contentDocumentType: typeof cd,
        contentDocumentIsNull: cd === null,
        postMessage: readProp("postMessage"),
        closed: readProp("closed"),
        length: readProp("length"),
        location: readProp("location"),
        document: readProp("document"),
        frames: readProp("frames"),
        self: readProp("self"),
        window: readProp("window"),
        origin: readProp("origin"),
        name: readProp("name"),
      };
    } finally {
      try { document.body.removeChild(iframe); } catch (e) {}
    }
  });

  // ============ URL / URLSearchParams / Headers / Request / Response shapes ============
  out.platformApis = safe(() => ({
    URL: {
      type: typeof URL,
      canConstruct: (function () { try { return !!new URL("https://a.b"); } catch (e) { return false; } })(),
      protoNames: URL?.prototype ? Object.getOwnPropertyNames(URL.prototype) : null,
    },
    URLSearchParams: {
      type: typeof URLSearchParams,
      protoNames: URLSearchParams?.prototype ? Object.getOwnPropertyNames(URLSearchParams.prototype) : null,
    },
    Headers: {
      type: typeof Headers,
      protoNames: Headers?.prototype ? Object.getOwnPropertyNames(Headers.prototype) : null,
    },
    Request: { type: typeof Request, protoCount: Request?.prototype ? Object.getOwnPropertyNames(Request.prototype).length : null },
    Response: { type: typeof Response, protoCount: Response?.prototype ? Object.getOwnPropertyNames(Response.prototype).length : null },
    Blob: { type: typeof Blob, protoNames: Blob?.prototype ? Object.getOwnPropertyNames(Blob.prototype) : null },
    File: { type: typeof File, protoCount: File?.prototype ? Object.getOwnPropertyNames(File.prototype).length : null },
    FormData: { type: typeof FormData, protoCount: FormData?.prototype ? Object.getOwnPropertyNames(FormData.prototype).length : null },
  }));

  // ============ Intl surface ============
  out.intl = safe(() => {
    const out2 = { type: typeof Intl };
    if (typeof Intl === "undefined") return out2;
    try { out2.supportedLocalesOf = Intl.DateTimeFormat.supportedLocalesOf(["en-US", "fr-FR", "ja-JP"]); } catch (e) {}
    try { out2.resolvedDefault = Intl.DateTimeFormat().resolvedOptions(); } catch (e) {}
    try { out2.numberFormatDefault = Intl.NumberFormat().resolvedOptions(); } catch (e) {}
    try { out2.collatorDefault = Intl.Collator().resolvedOptions(); } catch (e) {}
    try { out2.relativeTimeFormatDefault = Intl.RelativeTimeFormat().resolvedOptions(); } catch (e) {}
    try { out2.pluralRulesDefault = Intl.PluralRules().resolvedOptions(); } catch (e) {}
    try { out2.listFormatDefault = Intl.ListFormat().resolvedOptions(); } catch (e) {}
    try { out2.displayNamesDefault = Intl.DisplayNames(undefined, { type: "region" }).resolvedOptions(); } catch (e) {}
    try { out2.segmenterDefault = Intl.Segmenter().resolvedOptions(); } catch (e) {}
    return out2;
  });

  // ============ Notification / Clipboard ============
  out.notification = safe(() => {
    if (typeof Notification === "undefined") return { supported: false };
    return {
      supported: true,
      permission: Notification.permission,
      protoNames: Notification.prototype ? Object.getOwnPropertyNames(Notification.prototype) : null,
      maxActionsType: typeof Notification.maxActions,
    };
  });
  out.clipboard = safe(() => {
    const clip = nav.clipboard;
    if (!clip) return { supported: false };
    return {
      supported: true,
      methods: Object.getOwnPropertyNames(Object.getPrototypeOf(clip)),
      writeTextType: typeof clip.writeText,
      readTextType: typeof clip.readText,
    };
  });

  // ============ Security context / browsing context hierarchy ============
  out.browsingContext = safe(() => ({
    isSecureContext: typeof isSecureContext !== "undefined" ? isSecureContext : null,
    crossOriginIsolated: typeof crossOriginIsolated !== "undefined" ? crossOriginIsolated : null,
    originAgentCluster: typeof originAgentCluster !== "undefined" ? originAgentCluster : null,
    topIsSelf: window.top === window,
    parentIsSelf: window.parent === window,
    opener: window.opener === null ? "null" : typeof window.opener,
    framesLength: window.frames?.length,
    documentOrigin: document.origin,
    documentDomain: document.domain,
    // Chrome treats window == window.self == window.window. Each should
    // be the same reference.
    windowSelfIdentity: window.window === window && window.self === window,
  }));

  // ============ PerformanceObserver / supported entry types ============
  out.performanceObserver = safe(() => {
    if (typeof PerformanceObserver === "undefined") return { supported: false };
    return {
      supported: true,
      supportedEntryTypes: Array.from(PerformanceObserver.supportedEntryTypes || []),
    };
  });

  // ============ DOM query behaviour (sanity) ============
  // Detectors call document.createElement with odd args and inspect the
  // result. Ensure shape of HTMLUnknownElement etc is right.
  out.domShape = safe(() => {
    const div = document.createElement("div");
    const unknown = document.createElement("fakefooelement");
    return {
      divCtor: div.constructor.name,
      unknownCtor: unknown.constructor.name,
      divOuterHTML: div.outerHTML,
      canCreateSVG: !!document.createElementNS?.("http://www.w3.org/2000/svg", "svg"),
    };
  });

  // ============ Storage APIs ============
  out.storage = safe(() => ({
    localStorageType: typeof localStorage,
    sessionStorageType: typeof sessionStorage,
    localStorageProtoName: localStorage?.constructor?.name,
    localStoragePersisted: (function () {
      try { localStorage.setItem("__probe", "1"); const v = localStorage.getItem("__probe"); localStorage.removeItem("__probe"); return v === "1"; } catch { return false; }
    })(),
    indexedDBType: typeof indexedDB,
    indexedDBOpenType: typeof indexedDB?.open,
    cachesType: typeof caches,
    openDatabaseType: typeof window.openDatabase,  // deprecated, but presence tested by some
  }));

  // ============ Service worker / push / notifications ============
  out.serviceWorkerState = safe(() => {
    const sw = nav.serviceWorker;
    if (!sw) return { supported: false };
    return {
      supported: true,
      controllerType: typeof sw.controller,
      readyType: typeof sw.ready,
      registerType: typeof sw.register,
      ctorName: sw.constructor?.name,
    };
  });

  // ============ Crypto / SubtleCrypto ============
  out.crypto = safe(() => {
    if (typeof crypto === "undefined") return { supported: false };
    return {
      supported: true,
      getRandomValuesType: typeof crypto.getRandomValues,
      randomUUIDType: typeof crypto.randomUUID,
      subtleType: typeof crypto.subtle,
      subtleDigestType: typeof crypto.subtle?.digest,
      subtleImportKeyType: typeof crypto.subtle?.importKey,
    };
  });

  // ============ RTC / PeerConnection ============
  out.webrtc = safe(() => {
    const RTCpc = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (typeof RTCpc !== "function") return { supported: false };
    return {
      supported: true,
      ctorName: RTCpc.name,
      ctorLength: RTCpc.length,
      prototypeHasAddTransceiver: typeof RTCpc.prototype.addTransceiver === "function",
      prototypeHasCreateOffer: typeof RTCpc.prototype.createOffer === "function",
      generateCertificateType: typeof RTCpc.generateCertificate,
    };
  });

  // ============ History / navigation ============
  out.history = safe(() => ({
    length: history?.length,
    scrollRestoration: history?.scrollRestoration,
    stateType: typeof history?.state,
    pushStateType: typeof history?.pushState,
    replaceStateType: typeof history?.replaceState,
  }));

  // ============ DOM Ranges / Selection ============
  out.selection = safe(() => {
    const sel = window.getSelection?.();
    if (!sel) return { supported: false };
    return {
      supported: true,
      rangeCount: sel.rangeCount,
      type: sel.type,
      ctorName: sel.constructor?.name,
      protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(sel)).slice(0, 40),
    };
  });

  // ============ Generic globals enumeration ============
  // Check TYPEOF for every candidate global — if we've missed any API
  // Chrome exposes, an undefined on stack side vs function on the
  // oracle side will surface.
  out.moreGlobals = safe(() => {
    const keys = [
      "ResizeObserver", "IntersectionObserver", "MutationObserver", "PerformanceObserver",
      "AbortController", "AbortSignal", "CustomEvent", "EventTarget",
      "MessageChannel", "MessagePort",
      "CompressionStream", "DecompressionStream",
      "ReadableStreamBYOBReader", "ReadableStreamDefaultReader",
      "DOMParser", "XSLTProcessor", "Comment", "CDATASection",
      "StaticRange", "Range", "Selection",
      "Screen", "ScreenOrientation", "VisualViewport",
      "MediaQueryList", "NodeIterator", "TreeWalker",
      "HTMLDialogElement", "HTMLDetailsElement", "HTMLMeterElement",
      "HTMLPictureElement", "HTMLProgressElement", "HTMLTemplateElement",
      "ShadowRoot", "HTMLSlotElement", "CustomElementRegistry",
      "Worker", "Worklet", "DedicatedWorkerGlobalScope",
      "Atomics", "WeakRef", "FinalizationRegistry",
      "BigInt64Array", "BigUint64Array",
    ];
    const present = {};
    for (const k of keys) {
      try { present[k] = typeof globalThis[k]; } catch (e) { present[k] = "ERR"; }
    }
    return present;
  });

  // ============ CSS parsing / computed style ============
  out.computedStyle = safe(() => {
    const cs = getComputedStyle(document.body);
    return {
      cssLength: cs.length,
      colorType: typeof cs.color,
      fontSizeType: typeof cs.fontSize,
      getPropertyValueType: typeof cs.getPropertyValue,
      body_backgroundColor: cs.backgroundColor,
      body_color: cs.color,
      accentColor: cs.accentColor,
      // System colors — Chrome maps these to specific values; anti-
      // detect patches may re-map. Detectors probe these.
      css_ActiveText: cs.getPropertyValue("color").length > 0 ? "readable" : "empty",
    };
  });

  // ============ document.defaultView identity + document.location ============
  out.documentIdentity = safe(() => ({
    defaultViewIsWindow: document.defaultView === window,
    locationIsWindowLocation: document.location === window.location,
    documentURIMatchesHref: document.documentURI === location.href,
    baseURIIsLocationHref: document.baseURI === location.href,
  }));

  return out;
`;

// ------- Oracle runner (real Chromium via chromium-bridge) -------

export interface OracleCaptureOptions {
  url?: string;
  settleMs?: number;
  /**
   * When set, engages the fingerprint-chromium patches' platform spoof
   * (e.g. "windows", "macos", "linux"). Use this to pin the oracle to
   * the same OS our stack profile spoofs, so platform-choice diffs
   * drop out of the report and only real bugs remain.
   */
  fingerprintPlatform?: "windows" | "macos" | "linux";
  /** Random seed for the patches' deterministic fingerprinting. */
  fingerprintSeed?: number;
}

export async function captureViaChromium(
  opts: OracleCaptureOptions = {},
): Promise<{ signals: any; meta: { runner: "chromium"; url: string; elapsedMs: number; chromiumVersion: string } }> {
  const url = opts.url ?? "https://example.com/";
  const t0 = Date.now();
  // We don't use chromiumFetch directly because we need a live `page`
  // to call evaluate(). Borrow puppeteer here the same way
  // chromium-bridge does.
  const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
  const mod = await importRuntime("puppeteer");
  const puppeteer = (mod.default ?? mod);

  const chromiumBinary = process.env.STEER_CHROMIUM_BINARY ?? path.join(
    os.homedir(),
    "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium",
  );
  const userDataDir = `/tmp/steer-oracle-${Date.now()}`;
  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ];
  if (opts.fingerprintPlatform) {
    args.push(
      `--fingerprint=${opts.fingerprintSeed ?? 42}`,
      `--fingerprint-platform=${opts.fingerprintPlatform}`,
      "--fingerprint-brand=chrome",
    );
  }
  const browser = await puppeteer.launch({
    executablePath: chromiumBinary,
    headless: false,
    ignoreDefaultArgs: true,
    defaultViewport: null,
    args,
  });
  try {
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch {}
    if (opts.settleMs) await new Promise((r) => setTimeout(r, opts.settleMs));
    // Puppeteer's page.evaluate takes either a function or an
    // expression string; a string is evaluated as-is. Our
    // SIGNAL_CAPTURE_EXPRESSION uses `await` + `return`, so wrap it in
    // an async IIFE so it's a valid top-level expression.
    const wrapped = `(async () => { ${SIGNAL_CAPTURE_EXPRESSION} })()`;
    const signals = await page.evaluate(wrapped);
    const elapsedMs = Date.now() - t0;
    const chromiumVersion = await browser.version();
    return { signals, meta: { runner: "chromium", url, elapsedMs, chromiumVersion } };
  } finally {
    await browser.close();
  }
}

// ------- Our-stack runner (happy-dom via renderPage) -------

export interface StackCaptureOptions {
  url?: string;
  html?: string;
  profileSeed?: number;
}

export async function captureViaStack(
  opts: StackCaptureOptions = {},
): Promise<{ signals: any; meta: { runner: "stack"; url: string; elapsedMs: number } }> {
  const url = opts.url ?? "https://example.com/";
  const html = opts.html ?? "<!doctype html><html><head></head><body></body></html>";
  const profile = selectProfile(opts.profileSeed ?? 1);
  const t0 = Date.now();
  const result = await renderPage({
    html,
    url,
    profile,
    cookieJar: new CookieJar(),
    timeout: 30_000,
    scriptTimeout: 5_000,
    skipExtraction: true,
    evaluation: {
      expression: SIGNAL_CAPTURE_EXPRESSION,
      timeout: 20_000,
    },
  });
  const signals = (result as any).evaluationResult;
  return { signals, meta: { runner: "stack", url, elapsedMs: Date.now() - t0 } };
}

// ------- Utility: persist a capture for offline diffing -------

export function writeCapture(filename: string, capture: any): string {
  const dir = "/tmp/steer-signal-captures";
  fs.mkdirSync(dir, { recursive: true });
  const fullPath = path.join(dir, filename);
  fs.writeFileSync(fullPath, JSON.stringify(capture, null, 2));
  return fullPath;
}
