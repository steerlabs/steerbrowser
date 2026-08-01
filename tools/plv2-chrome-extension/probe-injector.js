/*
 * Runs at document_start in the MAIN world of every frame matching
 * yelp.com or captcha-delivery.com — including the cross-origin iframe
 * where the DataDome SDK actually executes. Monkey-patches Uint8Array +
 * interstitialCallback + XHR to snapshot the plaintext buffer the VM
 * builds just before AES encryption.
 *
 * The snapshot is stashed on window.__plv2CaptureDump() and copied out via
 * chrome.runtime.sendMessage to the background worker, which persists it
 * to chrome.storage.local so the popup can read it back.
 */
(function () {
  if (window.__plv2ExtInstalled) return;
  window.__plv2ExtInstalled = true;
  const frameTag = (function () {
    try {
      return window.top === window ? "top" : `iframe@${window.location.host}`;
    } catch (e) {
      return `iframe@cross-origin`;
    }
  })();

  window.__plv2 = {
    frame: frameTag,
    origin: location.origin,
    href: location.href,
    allocLog: [],
    buffers: new Map(),
    nextId: 1,
    callbackFired: false,
    capturedPayload: null,
    postBody: null,
    postBodyLen: 0,
    postHeaders: null,
    postMethod: null,
    postUrl: null,
    postTransport: null,
    snapshotAtSend: null,
    snapshotAtCallback: null,
    snapshotAtPreNav: null,
    preNavUrl: null,
  };

  function bufToArr(u8) {
    try { return Array.from(u8); } catch (e) { return []; }
  }
  function snapshotAll() {
    const out = [];
    window.__plv2.buffers.forEach(function (rec, id) {
      try {
        const bytes = bufToArr(rec.inst);
        const nonZero = bytes.filter(function (b) { return b !== 0; }).length;
        if (nonZero > 50) {
          out.push({ id: id, size: rec.size, nonZeroCount: nonZero, bytes: bytes });
        }
      } catch (e) {}
    });
    return out;
  }

  const origU8 = window.Uint8Array;
  const plv2IdSymbol = Symbol.for("__plv2_id");
  window.Uint8Array = new Proxy(origU8, {
    construct: function (target, args) {
      const inst = Reflect.construct(target, args, target);
      try {
        const size = inst.length;
        if (size >= 200) {
          const id = window.__plv2.nextId++;
          window.__plv2.buffers.set(id, { inst: inst, size: size });
          window.__plv2.allocLog.push({ id: id, size: size, t: Date.now() });
          try { inst[plv2IdSymbol] = id; } catch (e) {}
        }
      } catch (e) {}
      return inst;
    },
  });

  // Wrap WebAssembly.instantiate to log every wasm export call + snapshot
  // the WASM memory region at the buffer pointers.
  window.__plv2.wasmCalls = [];
  try {
    const origInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = function () {
      const result = origInstantiate.apply(this, arguments);
      return Promise.resolve(result).then(function (r) {
        try {
          const instance = r.instance || r;
          const exports = instance.exports;
          if (!exports) return r;
          const memory = exports.memory;
          const wrapped = {};
          // Copy all non-function exports directly
          for (const key of Object.keys(exports)) {
            const val = exports[key];
            if (typeof val === "function") {
              wrapped[key] = (function (name, fn) {
                return function () {
                  const argsArr = Array.from(arguments);
                  // For wasm_b/wasm_c, try to snapshot memory around arg pointers
                  let memSnap = null;
                  try {
                    if (memory && memory.buffer && argsArr.length >= 2) {
                      const view = new Uint8Array(memory.buffer);
                      const ptr = argsArr[0];
                      const len = argsArr[1];
                      if (typeof ptr === "number" && typeof len === "number" && len > 0 && len < 100000 && ptr + len <= view.length) {
                        memSnap = Array.from(view.subarray(ptr, ptr + len));
                      }
                    }
                  } catch (e) {}
                  const t0 = performance.now();
                  const ret = fn.apply(this, arguments);
                  const t1 = performance.now();
                  try {
                    window.__plv2.wasmCalls.push({
                      name: name,
                      args: argsArr.map(function (a) { return typeof a === "number" ? a : typeof a; }),
                      argLen: argsArr.length,
                      returnType: typeof ret,
                      memSnapLen: memSnap ? memSnap.length : null,
                      memSnapSample: memSnap ? memSnap.slice(0, 300) : null,
                      elapsedMs: t1 - t0,
                      t: Date.now(),
                    });
                    if (window.__plv2.wasmCalls.length > 200) window.__plv2.wasmCalls.shift();
                  } catch (e) {}
                  return ret;
                };
              })(key, val);
            } else {
              wrapped[key] = val;
            }
          }
          // Replace exports on the instance. WASM instances have read-only
          // .exports, so we replace via Proxy.
          Object.defineProperty(instance, "exports", {
            value: new Proxy(exports, {
              get: function (t, p) {
                if (wrapped.hasOwnProperty(p)) return wrapped[p];
                return Reflect.get(t, p);
              },
            }),
            configurable: true,
          });
        } catch (e) {
          console.log("[plv2 wasm hook] error:", e && e.message);
        }
        return r;
      });
    };
  } catch (e) {}

  let cbHooked = false;
  try {
    Object.defineProperty(window, "interstitialCallback", {
      configurable: true,
      get: function () { return window.__plv2InterstitialCbReal; },
      set: function (fn) {
        if (cbHooked) return;
        cbHooked = true;
        window.__plv2InterstitialCbReal = function (payload, cb) {
          try {
            window.__plv2.callbackFired = true;
            window.__plv2.capturedPayload = {
              plv2: payload && typeof payload === "object" ? payload.plv2 || null : null,
              plv3: payload && typeof payload === "object" ? payload.plv3 || null : null,
              keys: payload && typeof payload === "object" ? Object.keys(payload) : [],
            };
            window.__plv2.snapshotAtCallback = snapshotAll();
          } catch (e) {}
          return fn.apply(this, arguments);
        };
      },
    });
  } catch (e) {}

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__trackedUrl = url;
      this.__trackedMethod = method;
      this.__trackedHeaders = [];
      return origOpen.apply(this, arguments);
    };
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        if (!this.__trackedHeaders) this.__trackedHeaders = [];
        this.__trackedHeaders.push([String(name), String(value)]);
      } catch (e) {}
      return origSetHeader.apply(this, arguments);
    };
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (typeof body === "string" && this.__trackedUrl && this.__trackedUrl.indexOf("/interstitial/") >= 0) {
          window.__plv2.postBody = body;
          window.__plv2.postBodyLen = body.length;
          window.__plv2.postHeaders = this.__trackedHeaders || [];
          window.__plv2.postMethod = this.__trackedMethod || "POST";
          window.__plv2.postUrl = this.__trackedUrl;
          window.__plv2.postTransport = "xhr";
          window.__plv2.snapshotAtSend = snapshotAll();
          // Publish via postMessage so the top frame can forward to the
          // extension background worker (cross-origin iframes can't message
          // the background directly via chrome.runtime from content scripts
          // injected into the page's MAIN world — messaging goes through
          // window.postMessage to an ISOLATED content script).
          try {
            window.postMessage({ __plv2_event: "atSend", frame: frameTag, at: Date.now(), dump: window.__plv2CaptureDump() }, "*");
          } catch (e) {}
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  } catch (e) {}

  // Insurance: hook fetch() too in case the SDK ever switches away from
  // XHR. Chrome's DataDome SDK has historically used XHR, but future
  // versions could migrate to fetch.
  try {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      let url = "";
      try { url = typeof input === "string" ? input : (input && input.url) || ""; } catch (e) {}
      if (url && url.indexOf("/interstitial/") >= 0 && init && init.body && typeof init.body === "string") {
        try {
          window.__plv2.postBody = init.body;
          window.__plv2.postBodyLen = init.body.length;
          window.__plv2.postHeaders = init.headers
            ? (init.headers instanceof Headers
              ? Array.from(init.headers.entries())
              : Object.entries(init.headers))
            : [];
          window.__plv2.postMethod = init.method || "GET";
          window.__plv2.postUrl = url;
          window.__plv2.postTransport = "fetch";
          window.__plv2.snapshotAtSend = snapshotAll();
          window.postMessage({ __plv2_event: "atSend", frame: frameTag, at: Date.now() }, "*");
        } catch (e) {}
      }
      return origFetch.apply(this, arguments);
    };
  } catch (e) {}

  try {
    const origReplace = window.location.replace.bind(window.location);
    Object.defineProperty(window.location, "replace", {
      configurable: true,
      value: function (url) {
        try {
          window.__plv2.preNavUrl = String(url);
          window.__plv2.snapshotAtPreNav = snapshotAll();
          try {
            // Push the full dump via postMessage to the page; ISOLATED world
            // content script listens and forwards to the background worker.
            window.postMessage(
              {
                __plv2_event: "preNav",
                frame: frameTag,
                origin: window.__plv2.origin,
                href: window.__plv2.href,
                captured: window.__plv2.capturedPayload,
                postBody: window.__plv2.postBody,
                postBodyLen: window.__plv2.postBodyLen,
                postHeaders: window.__plv2.postHeaders,
                postMethod: window.__plv2.postMethod,
                postUrl: window.__plv2.postUrl,
                postTransport: window.__plv2.postTransport,
                preNavUrl: window.__plv2.preNavUrl,
                snapshotAtSend: window.__plv2.snapshotAtSend,
                snapshotAtCallback: window.__plv2.snapshotAtCallback,
                snapshotAtPreNav: window.__plv2.snapshotAtPreNav,
                liveSnapshot: snapshotAll(),
                allocs: window.__plv2.allocLog,
                userAgent: navigator.userAgent,
              },
              "*",
            );
          } catch (e) {}
        } catch (e) {}
        return origReplace(url);
      },
    });
  } catch (e) {}

  window.__plv2CaptureDump = function () {
    return {
      frame: frameTag,
      origin: window.__plv2.origin,
      href: window.__plv2.href,
      captured: window.__plv2.capturedPayload,
      postBody: window.__plv2.postBody,
      postBodyLen: window.__plv2.postBodyLen,
      postHeaders: window.__plv2.postHeaders,
      postMethod: window.__plv2.postMethod,
      postUrl: window.__plv2.postUrl,
      postTransport: window.__plv2.postTransport,
      preNavUrl: window.__plv2.preNavUrl,
      snapshotAtSend: window.__plv2.snapshotAtSend,
      snapshotAtCallback: window.__plv2.snapshotAtCallback,
      snapshotAtPreNav: window.__plv2.snapshotAtPreNav,
      liveSnapshot: snapshotAll(),
      allocs: window.__plv2.allocLog,
      wasmCalls: window.__plv2.wasmCalls,
      userAgent: navigator.userAgent,
    };
  };

  // Also publish a dump periodically so the iframe's state is preserved
  // even when it navigates before the user clicks the popup.
  let pubCount = 0;
  const publishInterval = setInterval(function () {
    if (pubCount++ > 40) { clearInterval(publishInterval); return; }
    try {
      const dump = window.__plv2CaptureDump();
      if (dump.allocs.length > 0) {
        window.postMessage({ __plv2_event: "tick", dump: dump }, "*");
      }
    } catch (e) {}
  }, 500);
})();
