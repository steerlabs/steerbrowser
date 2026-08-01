/**
 * Client-side detector probe.
 *
 * The full battery of signals a modern anti-bot system checks. We emit the
 * exact same JavaScript from the detector server to both real Chrome (via
 * opensteer/puppeteer) and our engine, then diff the JSON report.
 *
 * Anything divergent is a detection risk. The only acceptable outcome is
 * byte-identical output.
 *
 * This file exports the probe body as a string so it can be embedded in the
 * HTML served by the detector server and also passed to evalInSteer for a
 * direct run.
 */

export const PROBE_SCRIPT = `
(async () => {
  const start = performance.now();
  const out = {};
  const timings = {};
  const t = (name, fn) => {
    const s = performance.now();
    try { const v = fn(); timings[name] = performance.now() - s; return v; }
    catch (e) { timings[name + ":error"] = String(e && e.message || e); return null; }
  };
  const ta = async (name, fn) => {
    const s = performance.now();
    try { const v = await fn(); timings[name] = performance.now() - s; return v; }
    catch (e) { timings[name + ":error"] = String(e && e.message || e); return null; }
  };

  // -- Surface enumeration helpers --
  const describeFn = (fn) => {
    if (typeof fn !== "function") return null;
    try {
      return {
        name: fn.name,
        length: fn.length,
        toString: Function.prototype.toString.call(fn),
        hasPrototype: Object.prototype.hasOwnProperty.call(fn, "prototype"),
        ownKeys: Object.getOwnPropertyNames(fn).sort(),
      };
    } catch (e) { return { error: String(e && e.message || e) }; }
  };
  const describeProp = (obj, key) => {
    try {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc) return null;
      const v = desc.value;
      return {
        hasValue: "value" in desc,
        hasGet: Boolean(desc.get),
        hasSet: Boolean(desc.set),
        writable: desc.writable ?? null,
        enumerable: desc.enumerable ?? null,
        configurable: desc.configurable ?? null,
        typeofValue: typeof v,
        isFunction: typeof v === "function",
        functionName: typeof v === "function" ? v.name : undefined,
      };
    } catch (e) { return { error: String(e && e.message || e) }; }
  };

  // -- 1. Navigator surface --
  out.navigator = t("navigator", () => {
    const nav = navigator;
    const fields = {
      userAgent: nav.userAgent,
      platform: nav.platform,
      vendor: nav.vendor,
      vendorSub: nav.vendorSub,
      productSub: nav.productSub,
      appCodeName: nav.appCodeName,
      appName: nav.appName,
      appVersion: nav.appVersion,
      language: nav.language,
      languages: Array.isArray(nav.languages) ? nav.languages.slice() : nav.languages,
      onLine: nav.onLine,
      cookieEnabled: nav.cookieEnabled,
      webdriver: nav.webdriver,
      hardwareConcurrency: nav.hardwareConcurrency,
      deviceMemory: nav.deviceMemory,
      maxTouchPoints: nav.maxTouchPoints,
      pdfViewerEnabled: nav.pdfViewerEnabled,
      doNotTrack: nav.doNotTrack,
      javaEnabled: typeof nav.javaEnabled === "function" ? String(nav.javaEnabled()) : null,
      vibrate: typeof nav.vibrate,
      sendBeacon: typeof nav.sendBeacon,
      getBattery: typeof nav.getBattery,
      connection: nav.connection ? {
        effectiveType: nav.connection.effectiveType,
        rtt: nav.connection.rtt,
        downlink: nav.connection.downlink,
        saveData: nav.connection.saveData,
      } : null,
      userAgentData: nav.userAgentData ? {
        mobile: nav.userAgentData.mobile,
        platform: nav.userAgentData.platform,
        brands: Array.isArray(nav.userAgentData.brands) ? nav.userAgentData.brands.slice() : null,
      } : null,
      plugins: Array.from(nav.plugins ?? []).map((p) => ({ name: p.name, filename: p.filename, description: p.description })),
      mimeTypes: Array.from(nav.mimeTypes ?? []).map((m) => ({ type: m.type, suffixes: m.suffixes, description: m.description })),
    };
    return fields;
  });

  // -- 2. Window/Screen --
  out.screen = t("screen", () => ({
    width: screen.width,
    height: screen.height,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    availLeft: screen.availLeft,
    availTop: screen.availTop,
    colorDepth: screen.colorDepth,
    pixelDepth: screen.pixelDepth,
    orientation: screen.orientation ? String(screen.orientation.type) : null,
  }));
  out.window = t("window", () => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    devicePixelRatio: window.devicePixelRatio,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    screenX: window.screenX,
    screenY: window.screenY,
    hasChrome: typeof window.chrome !== "undefined",
    hasOpera: typeof window.opera !== "undefined",
    locationOrigin: location.origin,
    hasIndexedDB: typeof window.indexedDB !== "undefined",
    hasWebGL2: typeof WebGL2RenderingContext !== "undefined",
    hasOffscreenCanvas: typeof OffscreenCanvas !== "undefined",
    hasBroadcastChannel: typeof BroadcastChannel !== "undefined",
    hasSharedWorker: typeof SharedWorker !== "undefined",
    hasServiceWorker: typeof navigator.serviceWorker !== "undefined",
  }));

  // -- 3. Chrome-specific window.chrome --
  out.chrome = t("chrome", () => {
    const c = window.chrome;
    if (!c) return null;
    return {
      hasApp: !!c.app,
      hasRuntime: !!c.runtime,
      hasCsi: typeof c.csi === "function",
      hasLoadTimes: typeof c.loadTimes === "function",
      runtimeKeys: c.runtime ? Object.keys(c.runtime).sort() : [],
    };
  });

  // -- 4. Permissions --
  out.permissions = await ta("permissions", async () => {
    const names = ["geolocation", "notifications", "camera", "microphone", "midi", "clipboard-read"];
    const results = {};
    for (const n of names) {
      try {
        const r = await navigator.permissions.query({ name: n });
        results[n] = r.state;
      } catch (e) {
        results[n] = "error:" + String(e && e.message || e);
      }
    }
    return results;
  });

  // -- 5. Intl/timezone --
  out.intl = t("intl", () => ({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    calendar: Intl.DateTimeFormat().resolvedOptions().calendar,
    numberingSystem: Intl.DateTimeFormat().resolvedOptions().numberingSystem,
    tzOffset: new Date().getTimezoneOffset(),
  }));

  // -- 6. Canvas 2D fingerprint --
  out.canvas2d = t("canvas2d", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 300;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = "top";
    ctx.font = '14px "Arial"';
    ctx.fillStyle = "#f60";
    ctx.fillRect(125, 1, 62, 20);
    ctx.fillStyle = "#069";
    ctx.fillText("Cwm fjordbank glyphs vext quiz, 😃", 2, 15);
    ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
    ctx.fillText("Cwm fjordbank glyphs vext quiz, 😃", 4, 17);
    const url = canvas.toDataURL();
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    // Simple hash
    let h = 0;
    for (let i = 0; i < data.length; i += 997) {
      h = ((h << 5) - h + data[i]) | 0;
    }
    return {
      toDataURLHash: url.length, // length is a useful rough signal
      urlPrefix: url.slice(0, 50),
      imageDataSampleHash: h,
      // Sample a handful of pixel values
      pixelsAt: {
        "50,10": Array.from(data.slice(((10 * 300) + 50) * 4, ((10 * 300) + 50) * 4 + 4)),
        "130,10": Array.from(data.slice(((10 * 300) + 130) * 4, ((10 * 300) + 130) * 4 + 4)),
        "10,40": Array.from(data.slice(((40 * 300) + 10) * 4, ((40 * 300) + 10) * 4 + 4)),
      },
    };
  });

  // -- 7. WebGL --
  out.webgl = t("webgl", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return { available: false };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const info = {
      VENDOR: gl.getParameter(gl.VENDOR),
      RENDERER: gl.getParameter(gl.RENDERER),
      VERSION: gl.getParameter(gl.VERSION),
      SHADING_LANGUAGE_VERSION: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      UNMASKED_VENDOR: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null,
      UNMASKED_RENDERER: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      MAX_TEXTURE_SIZE: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      MAX_VIEWPORT_DIMS: Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) || []),
      MAX_VERTEX_UNIFORM_VECTORS: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS),
      MAX_FRAGMENT_UNIFORM_VECTORS: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      extensions: (gl.getSupportedExtensions() || []).sort(),
    };
    return info;
  });

  // -- 8. AudioContext fingerprint --
  out.audio = await ta("audio", async () => {
    if (typeof OfflineAudioContext === "undefined") return null;
    const ctx = new OfflineAudioContext(1, 44100, 44100);
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(10000, ctx.currentTime);
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-50, ctx.currentTime);
    compressor.knee.setValueAtTime(40, ctx.currentTime);
    compressor.ratio.setValueAtTime(12, ctx.currentTime);
    compressor.attack.setValueAtTime(0, ctx.currentTime);
    compressor.release.setValueAtTime(0.25, ctx.currentTime);
    osc.connect(compressor);
    compressor.connect(ctx.destination);
    osc.start(0);
    const buf = await ctx.startRendering();
    const data = buf.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i += 1) sum += Math.abs(data[i]);
    return { sampleRate: buf.sampleRate, numberOfChannels: buf.numberOfChannels, sum };
  });

  // -- 9. Font availability --
  out.fonts = await ta("fonts", async () => {
    if (!document.fonts || typeof document.fonts.check !== "function") return null;
    const families = ["Arial", "Helvetica", "Times New Roman", "Georgia", "Verdana", "Courier New", "Tahoma", "Comic Sans MS", "Impact", "Apple Color Emoji", "Menlo", "Monaco", "San Francisco", "Helvetica Neue", "Geneva"];
    const available = {};
    for (const family of families) {
      try { available[family] = document.fonts.check('12px "' + family + '"'); }
      catch (_e) { available[family] = "error"; }
    }
    return available;
  });

  // -- 10. Timing distributions --
  out.timingSamples = t("timing-samples", () => {
    const sample = (n, fn) => {
      const samples = [];
      for (let i = 0; i < n; i += 1) {
        const s = performance.now();
        fn();
        samples.push(performance.now() - s);
      }
      samples.sort((a, b) => a - b);
      return {
        p50: samples[Math.floor(samples.length / 2)],
        p95: samples[Math.floor(samples.length * 0.95)],
        min: samples[0],
        max: samples[samples.length - 1],
      };
    };
    return {
      crypto_getRandomValues_64b: sample(50, () => crypto.getRandomValues(new Uint8Array(64))),
      array_sort_1k: sample(20, () => {
        const a = new Array(1000).fill(0).map(() => Math.random());
        a.sort();
      }),
      json_parse_1k: sample(50, () => JSON.parse('{"a":1,"b":[1,2,3],"c":{"d":"x"}}')),
      regex_match: sample(50, () => /(\\w+)\\s(\\w+)/.exec("Hello World")),
    };
  });

  // -- 11. Native function authenticity (spot checks) --
  out.nativeFunctions = t("native-fns", () => {
    const checks = [
      { path: "fetch", fn: window.fetch },
      { path: "setTimeout", fn: window.setTimeout },
      { path: "atob", fn: window.atob },
      { path: "navigator.sendBeacon", fn: navigator.sendBeacon },
      { path: "document.createElement", fn: document.createElement.bind(document) },
      { path: "HTMLCanvasElement.prototype.toDataURL", fn: HTMLCanvasElement.prototype.toDataURL },
      { path: "HTMLCanvasElement.prototype.getContext", fn: HTMLCanvasElement.prototype.getContext },
      { path: "Element.prototype.addEventListener", fn: Element.prototype.addEventListener },
      { path: "EventTarget.prototype.dispatchEvent", fn: EventTarget.prototype.dispatchEvent },
      { path: "Array.prototype.push", fn: Array.prototype.push },
    ];
    const res = {};
    for (const c of checks) res[c.path] = describeFn(c.fn);
    return res;
  });

  // -- 12. Class toString --
  out.classToString = t("class-toString", () => {
    const names = ["HTMLElement", "HTMLCanvasElement", "Element", "Node", "EventTarget", "Event", "Navigator", "Window"];
    const out = {};
    for (const n of names) {
      try { out[n] = Function.prototype.toString.call(window[n]); } catch (e) { out[n] = null; }
    }
    return out;
  });

  // -- 13. Prototype chain checks --
  out.prototypeChain = t("proto-chain", () => {
    const canvas = document.createElement("canvas");
    return {
      canvas_instanceof_HTMLCanvasElement: canvas instanceof HTMLCanvasElement,
      canvas_instanceof_HTMLElement: canvas instanceof HTMLElement,
      canvas_instanceof_Element: canvas instanceof Element,
      canvas_instanceof_Node: canvas instanceof Node,
      canvas_instanceof_EventTarget: canvas instanceof EventTarget,
      canvas_constructor_name: canvas.constructor.name,
      canvas_constructor_eq_class: canvas.constructor === HTMLCanvasElement,
      canvas_proto_eq_HTMLCanvasElement_prototype: Object.getPrototypeOf(canvas) === HTMLCanvasElement.prototype,
      canvas_proto_proto_eq_HTMLElement_prototype: Object.getPrototypeOf(Object.getPrototypeOf(canvas)) === HTMLElement.prototype,
      toString_tag: Object.prototype.toString.call(canvas),
    };
  });

  // -- 14. Error stack format --
  out.errorStack = t("error-stack", () => {
    try { throw new Error("probe-error"); } catch (e) {
      const lines = (e.stack || "").split("\\n").slice(0, 5);
      return { stackFirstLines: lines, matchesChromeFormat: lines[0].startsWith("Error:") };
    }
  });

  // -- 15. Worker probe (blob URL) --
  out.worker = await ta("worker", async () => {
    try {
      const workerCode = "self.postMessage({ ok: true, nav: { hasUserAgentData: 'userAgentData' in self.navigator, hasLocks: 'locks' in self.navigator, hasStorage: 'storage' in self.navigator, hasDeviceMemory: 'deviceMemory' in self.navigator, hasCookieEnabled: 'cookieEnabled' in self.navigator, hasWebDriver: 'webdriver' in self.navigator, hasServiceWorker: 'serviceWorker' in self.navigator, hasMaxTouchPoints: 'maxTouchPoints' in self.navigator, platform: self.navigator.platform, userAgent: self.navigator.userAgent, hardwareConcurrency: self.navigator.hardwareConcurrency } });";
      const blob = new Blob([workerCode], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const w = new Worker(url);
      return await new Promise((resolve, reject) => {
        const t = setTimeout(() => { w.terminate(); reject(new Error("worker-timeout")); }, 5000);
        w.onmessage = (e) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(url); resolve(e.data); };
        w.onerror = (err) => { clearTimeout(t); w.terminate(); URL.revokeObjectURL(url); reject(new Error(String(err.message || err))); };
      });
    } catch (e) { return { error: String(e && e.message || e) }; }
  });

  out.totalMs = performance.now() - start;
  out.timings = timings;
  return out;
})()
`;

export type ProbeResult = Record<string, unknown>;
