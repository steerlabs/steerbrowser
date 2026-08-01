/**
 * Capture the plaintext bytes that the DataDome interstitial VM builds
 * just before AES encryption into plv2.
 *
 * Strategy:
 *   - Patch Uint8Array construction so every new typed array is wrapped
 *     behind a write-tracking Proxy. Large buffers (≥500 bytes) become the
 *     suspects for the plaintext.
 *   - Patch Uint8Array.prototype.set to log every bulk write.
 *   - When window.interstitialCallback fires (the moment the VM hands the
 *     final {plv2, plv3} off for POST), snapshot every tracked buffer AT
 *     THAT MOMENT. The largest non-empty buffer is the candidate plaintext
 *     (may already be post-encryption if encrypt-in-place; compare against
 *     the plv2 ciphertext length — if equal, it's ciphertext; if different
 *     by header/IV bytes, it's plaintext).
 *   - Also snapshot the buffer AFTER EACH `.set()` call so we can replay
 *     the build-up and spot the encryption boundary.
 *
 * Output files written to /tmp:
 *   plv2-plaintext.bin         — raw bytes of the suspect plaintext buffer
 *   plv2-plaintext-trace.json  — ordered list of writes: {offset, length,
 *                                 byteSnapshot, bufferLenAfter, triggeringApi}
 *   plv2-payload.json          — the final plv2/plv3 base64 captured in
 *                                 interstitialCallback
 */

process.env.STEER_CANVAS_2D_BACKEND = "native";

import fs from "node:fs";
import { fetchNavigationDocument, engineFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile, getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const target = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const profile = getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1);
const jar = new CookieJar();

const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30_000 });
const html = await initial.response.text();
const config = extractDataDomeConfig(html);
if (!config) {
  console.error("No DataDome config in initial response.");
  process.exit(1);
}
const ddCookie = jar.getCookies().find((c) => c.name === "datadome")?.value || config.cookie || "";
const url =
  `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}` +
  `&hash=${encodeURIComponent(config.hsh)}` +
  `&cid=${encodeURIComponent(ddCookie)}` +
  `&referer=${encodeURIComponent(target)}` +
  `&s=${config.s ?? ""}${config.e ? `&e=${config.e}` : ""}` +
  `&b=${config.b ?? ""}` +
  `&dm=cd`;
const resp = await engineFetch(url, {
  profile,
  cookieJar: jar,
  referrer: target,
  destination: "iframe",
  redirect: "manual",
  userActivation: false,
  timeout: 30_000,
});
const interHtml = await resp.response.text();

// Shim injected at <head>: install Uint8Array write-tracking BEFORE the SDK runs.
const captureShim = `<script>
(function () {
  window.__plv2 = {
    allocLog: [],       // [{size, createdAt, id, stack}]
    setLog: [],         // [{id, offset, srcLen, sample, time, bufSnapshotAfter}]
    callbackFired: false,
    capturedPayload: null,
    buffers: new Map(), // id -> {inst, size}
    nextId: 1,
  };

  var origU8 = window.Uint8Array;
  function logStack() {
    try { return (new Error().stack || "").split("\\n").slice(2, 6).join(" | "); } catch (e) { return ""; }
  }
  function bufToArr(u8, max) {
    try { return Array.from(u8.subarray(0, max || u8.length)); } catch (e) { return []; }
  }

  // Wrap every WASM instance's exports so every exported function call
  // logs its args and a snapshot of the memory region at the arg pointers.
  // Covers three possible instantiation paths that the SDK could use:
  // (1) WebAssembly.instantiate (returns {instance, module} via promise)
  // (2) WebAssembly.instantiateStreaming (same shape, streaming input)
  // (3) new WebAssembly.Instance(module, imports) (synchronous)
  window.__plv2.wasmCalls = [];
  window.__plv2.wasmInstanceCount = 0;
  window.__plv2.wasmPaths = { instantiate: 0, streaming: 0, newInstance: 0 };
  window.__plv2.wasmDiag = {
    hasWebAssembly: typeof WebAssembly !== "undefined",
    hasInstantiate: typeof WebAssembly !== "undefined" && typeof WebAssembly.instantiate === "function",
    hasStreaming: typeof WebAssembly !== "undefined" && typeof WebAssembly.instantiateStreaming === "function",
    hasModule: typeof WebAssembly !== "undefined" && typeof WebAssembly.Module === "function",
    hasInstance: typeof WebAssembly !== "undefined" && typeof WebAssembly.Instance === "function",
    hasCompile: typeof WebAssembly !== "undefined" && typeof WebAssembly.compile === "function",
  };
  window.__plv2.wrapAttempts = [];
  var wrappedInstances = new WeakSet();
  function wrapWasmInstance(instance) {
    var attempt = { step: "start", err: null };
    window.__plv2.wrapAttempts.push(attempt);
    try {
      if (!instance) { attempt.step = "no-instance"; return instance; }
      if (wrappedInstances.has(instance)) { attempt.step = "already-wrapped"; return instance; }
      var exportsRef = instance.exports;
      if (!exportsRef) { attempt.step = "no-exports"; return instance; }
      wrappedInstances.add(instance);
      window.__plv2.wasmInstanceCount++;
      attempt.step = "entering-wrap";
      var exports = exportsRef;
      try {
        window.__plv2.exportKeys = {
          Object_keys: Object.keys(exports || {}),
          getOwnPropertyNames: exports ? Object.getOwnPropertyNames(exports) : [],
          Reflect_ownKeys: exports ? Reflect.ownKeys(exports).map(String) : [],
          exportsTypeof: typeof exports,
          exportsToString: String(exports).slice(0, 100),
        };
      } catch (e) {
        window.__plv2.exportKeys = { error: String(e && e.message), exportsTypeof: typeof exports };
      }
      var exports = instance.exports;
      var memory = exports.memory;
      var wrapped = {};
      for (var key of Object.getOwnPropertyNames(exports)) {
        var val = exports[key];
        if (typeof val === "function") {
          wrapped[key] = (function (name, fn) {
            return function () {
              var argsArr = Array.from(arguments);
              var memSnap = null;
              try {
                if (memory && memory.buffer && argsArr.length >= 2) {
                  var view = new origU8(memory.buffer);
                  var ptr = argsArr[0];
                  var len = argsArr[1];
                  if (typeof ptr === "number" && typeof len === "number" && len > 0 && len < 100000 && ptr + len <= view.length) {
                    memSnap = Array.from(view.subarray(ptr, ptr + len));
                  }
                }
              } catch (e) {}
              var t0 = performance.now();
              var ret = fn.apply(this, arguments);
              var t1 = performance.now();
              // ALSO snapshot memory AFTER the call — the returned pointer
              // (if integer) may point to new output bytes.
              var postSnap = null;
              try {
                if (memory && memory.buffer && typeof ret === "number" && ret > 0 && ret < 100000000) {
                  var postView = new origU8(memory.buffer);
                  // Sample 256 bytes at the returned offset; if there's a
                  // length-prefix convention we'll see it.
                  var takeLen = 512;
                  if (ret + takeLen <= postView.length) {
                    postSnap = Array.from(postView.subarray(ret, ret + takeLen));
                  }
                }
              } catch (e) {}
              try {
                window.__plv2.wasmCalls.push({
                  name: name,
                  args: argsArr.map(function (a) { return typeof a === "number" ? a : typeof a; }),
                  argLen: argsArr.length,
                  ret: typeof ret === "number" ? ret : typeof ret,
                  memSnapLen: memSnap ? memSnap.length : null,
                  memSnapSample: memSnap ? memSnap.slice(0, 200) : null,
                  postSnapSample: postSnap ? postSnap.slice(0, 64) : null,
                  elapsedMs: t1 - t0,
                  t: Date.now(),
                });
                if (window.__plv2.wasmCalls.length > 400) window.__plv2.wasmCalls.shift();
              } catch (e) {}
              return ret;
            };
          })(key, val);
        } else {
          wrapped[key] = val;
        }
      }
      attempt.step = "defining-exports-proxy";
      window.__plv2.exportProxyGets = [];
      try {
        Object.defineProperty(instance, "exports", {
          value: new Proxy(exports, {
            get: function (t, p) {
              var key = typeof p === "string" ? p : String(p);
              window.__plv2.exportProxyGets.push(key);
              if (window.__plv2.exportProxyGets.length > 100) window.__plv2.exportProxyGets.shift();
              if (typeof p === "string" && wrapped.hasOwnProperty(p)) return wrapped[p];
              return Reflect.get(t, p);
            },
          }),
          configurable: true,
        });
        attempt.step = "wrap-ok";
      } catch (defErr) {
        attempt.err = String(defErr && defErr.message);
        attempt.step = "defineProperty-failed";
      }
    } catch (e) {
      attempt.err = String(e && e.message);
    }
    return instance;
  }

  try {
    var origInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = function () {
      window.__plv2.wasmPaths.instantiate++;
      var result = origInstantiate.apply(this, arguments);
      return Promise.resolve(result).then(function (r) {
        try { wrapWasmInstance(r.instance || r); } catch (e) {}
        return r;
      });
    };
  } catch (e) {}
  try {
    if (WebAssembly.instantiateStreaming) {
      var origStreaming = WebAssembly.instantiateStreaming;
      WebAssembly.instantiateStreaming = function () {
        window.__plv2.wasmPaths.streaming++;
        return origStreaming.apply(this, arguments).then(function (r) {
          try { wrapWasmInstance(r.instance || r); } catch (e) {}
          return r;
        });
      };
    }
  } catch (e) {}
  try {
    // wasm-bindgen typically passes imports under imports["wbg"] which is a
    // namespace object containing __wbg_set_*, __wbg_length_*, etc — the JS
    // helpers the WASM calls into. We wrap those functions so we see every
    // WASM-to-JS callback, including the byte-copy helpers that write the
    // plaintext from WASM memory into JS-visible buffers.
    window.__plv2.importCalls = [];
    window.__plv2.importsShape = null;
    window.__plv2.wrapImportsCount = 0;
    function wrapImports(imports) {
      window.__plv2.wrapImportsCount++;
      if (!imports || typeof imports !== "object") return imports;
      // Snapshot what imports we got
      try {
        var shape = { namespaces: {} };
        for (var ns of Object.keys(imports)) {
          var mod = imports[ns];
          if (mod && typeof mod === "object") {
            shape.namespaces[ns] = Object.keys(mod).slice(0, 50);
          }
        }
        window.__plv2.importsShape = shape;
      } catch (e) {}
      var wrappedImports = {};
      for (var ns of Object.keys(imports)) {
        var module = imports[ns];
        if (!module || typeof module !== "object") {
          wrappedImports[ns] = module;
          continue;
        }
        var wrappedModule = {};
        for (var fn of Object.keys(module)) {
          var f = module[fn];
          if (typeof f === "function") {
            wrappedModule[fn] = (function (nsName, fnName, origFn) {
              return function () {
                var argsArr = Array.from(arguments);
                try {
                  window.__plv2.importCalls.push({
                    ns: nsName,
                    fn: fnName,
                    args: argsArr.map(function (a) { return typeof a === "number" ? a : typeof a; }),
                    t: Date.now(),
                  });
                  if (window.__plv2.importCalls.length > 5000) window.__plv2.importCalls.shift();
                } catch (e) {}
                return origFn.apply(this, arguments);
              };
            })(ns, fn, f);
          } else {
            wrappedModule[fn] = f;
          }
        }
        wrappedImports[ns] = wrappedModule;
      }
      return wrappedImports;
    }

    var OrigInstance = WebAssembly.Instance;
    WebAssembly.Instance = new Proxy(OrigInstance, {
      construct: function (target, args) {
        window.__plv2.wasmPaths.newInstance++;
        // Wrap the imports arg (args[1]) before passing to WASM
        var wrappedArgs = args.slice();
        if (wrappedArgs.length >= 2) {
          wrappedArgs[1] = wrapImports(wrappedArgs[1]);
        }
        var inst = Reflect.construct(target, wrappedArgs);
        window.__plv2.instanceShape = {
          typeofInstance: typeof inst,
          hasExports: inst && "exports" in inst,
          exportsKeys: inst && inst.exports ? Object.getOwnPropertyNames(inst.exports).slice(0, 30) : [],
        };
        try { wrapWasmInstance(inst); } catch (e) {}
        return inst;
      },
    });
  } catch (e) {}

  var WrappedUint8Array = new Proxy(origU8, {
    construct: function (target, args) {
      var inst = Reflect.construct(target, args, target);
      try {
        var id = window.__plv2.nextId++;
        var size = inst.length;
        if (size >= 16) {
          window.__plv2.buffers.set(id, { inst: inst, size: size });
          window.__plv2.allocLog.push({
            id: id,
            size: size,
            createdAt: Date.now(),
            stack: logStack(),
          });
          if (inst[Symbol.for("__plv2_id")] === undefined) {
            try { inst[Symbol.for("__plv2_id")] = id; } catch (e) {}
          }
        }
      } catch (e) {}
      return inst;
    },
  });
  window.Uint8Array = WrappedUint8Array;

  // Patch prototype .set — bulk write is the common path.
  var origSet = origU8.prototype.set;
  origU8.prototype.set = function (src, offset) {
    var before = Date.now();
    var ret = origSet.apply(this, arguments);
    try {
      var id = this[Symbol.for("__plv2_id")];
      if (typeof id === "number" && this.length >= 200) {
        window.__plv2.setLog.push({
          id: id,
          offset: offset || 0,
          srcLen: src && src.length ? src.length : -1,
          srcSample: src && src.length ? Array.from(src).slice(0, 64) : null,
          bufLen: this.length,
          bufSnapshot: bufToArr(this, 8192),
          time: before,
          stack: logStack(),
        });
        if (window.__plv2.setLog.length > 5000) window.__plv2.setLog.shift();
      }
    } catch (e) {}
    return ret;
  };

  // Hook interstitialCallback — at this moment, every Uint8Array is either
  // pre-AES plaintext (unlikely at callback time) or post-AES ciphertext.
  var cbHooked = false;
  try {
    Object.defineProperty(window, "interstitialCallback", {
      configurable: true,
      get: function () { return window.__interstitialCbReal; },
      set: function (fn) {
        if (cbHooked) return;
        cbHooked = true;
        window.__interstitialCbReal = function (payload, cb) {
          try {
            window.__plv2.callbackFired = true;
            window.__plv2.capturedPayload = {
              plv2: payload && typeof payload === "object" ? (payload.plv2 || null) : null,
              plv3: payload && typeof payload === "object" ? (payload.plv3 || null) : null,
              keys: payload && typeof payload === "object" ? Object.keys(payload) : [],
            };
            // Capture all tracked buffer contents AT THIS MOMENT
            window.__plv2.atCallback = [];
            window.__plv2.buffers.forEach(function (rec, id) {
              try {
                var bytes = Array.from(rec.inst);
                var nonZero = bytes.filter(function (b) { return b !== 0; }).length;
                window.__plv2.atCallback.push({
                  id: id,
                  size: rec.size,
                  nonZeroCount: nonZero,
                  bytes: bytes,
                });
              } catch (e) {}
            });
          } catch (e) {}
          return fn.apply(this, arguments);
        };
      },
    });
  } catch (e) {}

  // Hook XHR send to also capture POST body at wire level
  try {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this._trackedMethod = method;
      this._trackedUrl = url;
      return origXhrOpen.apply(this, arguments);
    };
    var origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (typeof body === "string" && this._trackedUrl && this._trackedUrl.indexOf("/interstitial/") >= 0) {
          window.__plv2.postBody = body;
          window.__plv2.postBodyLen = body.length;
          window.__plv2.postBodyAt = Date.now();
          // At this moment every plaintext Uint8Array has finished being
          // built; snapshot now before the response handler navigates.
          window.__plv2.snapshotAtSend = [];
          window.__plv2.buffers.forEach(function (rec, id) {
            try {
              var bytes = Array.from(rec.inst);
              var nonZero = bytes.filter(function (b) { return b !== 0; }).length;
              if (nonZero >= 4) {
                window.__plv2.snapshotAtSend.push({
                  id: id,
                  size: rec.size,
                  nonZeroCount: nonZero,
                  bytes: bytes,
                });
              }
            } catch (e) {}
          });
        }
      } catch (e) {}
      return origXhrSend.apply(this, arguments);
    };
  } catch (e) {}

  // Intercept the navigation that DataDome does after a challenge response.
  // window.location.replace(url) wipes the realm — snapshot state first and
  // stash it in a global the outer renderer can still read before the nav
  // actually commits.
  try {
    var origReplace = window.location.replace;
    Object.defineProperty(window.location, "replace", {
      configurable: true,
      value: function (url) {
        try {
          window.__plv2.preNavUrl = String(url);
          window.__plv2.snapshotAtPreNav = [];
          window.__plv2.buffers.forEach(function (rec, id) {
            try {
              var bytes = Array.from(rec.inst);
              var nonZero = bytes.filter(function (b) { return b !== 0; }).length;
              if (nonZero >= 4) {
                window.__plv2.snapshotAtPreNav.push({
                  id: id,
                  size: rec.size,
                  nonZeroCount: nonZero,
                  bytes: bytes,
                });
              }
            } catch (e) {}
          });
          window.__plv2.preNavAt = Date.now();
        } catch (e) {}
        return origReplace.apply(this, arguments);
      },
    });
  } catch (e) {}

  window.__plv2CaptureReady = true;
})();
</script>`;

const shimmed = interHtml.replace("<head>", "<head>" + captureShim);

const runtime = new PageRuntime();
await runtime.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });

// Drive the VM with render cycles; after EACH cycle, dump state immediately
// so we can retain the last pre-navigation snapshot even if the SDK redirects.
let lastDump: any = null;
let finalState: any = null;
for (let i = 0; i < 30; i++) {
  const r = await runtime.render({
    scriptTimeout: 1200,
    captureNetwork: true,
    skipExtraction: true,
    evaluation: {
      expression: `
        if (!window.__plv2) return JSON.stringify({ wiped: true, docURL: document.URL });
        // Snapshot EVERY tracked buffer's non-zero state right now, regardless
        // of which hook fired. This is the reliable way to see the plaintext
        // as it's being built because the SDK uses index assignment (arr[i]=v)
        // instead of .set() so our .set() hook misses those writes.
        var liveSnap = [];
        window.__plv2.buffers.forEach(function (rec, id) {
          try {
            var bytes = Array.from(rec.inst);
            var nonZero = bytes.filter(function (b) { return b !== 0; }).length;
            if (nonZero >= 4) {
              liveSnap.push({ id: id, size: rec.size, nonZeroCount: nonZero, bytes: bytes });
            }
          } catch (e) {}
        });
        return JSON.stringify({
          captureReady: window.__plv2CaptureReady || false,
          allocCount: window.__plv2.allocLog.length,
          setCount: window.__plv2.setLog.length,
          callbackFired: window.__plv2.callbackFired || false,
          capturedPayload: window.__plv2.capturedPayload || null,
          postBodyLen: window.__plv2.postBodyLen || 0,
          postBody: window.__plv2.postBody || null,
          preNavUrl: window.__plv2.preNavUrl || null,
          snapshotAtSend: window.__plv2.snapshotAtSend || null,
          snapshotAtPreNav: window.__plv2.snapshotAtPreNav || null,
          atCallback: window.__plv2.atCallback || null,
          wasmCalls: window.__plv2.wasmCalls || [],
          wasmDiag: window.__plv2.wasmDiag || null,
          wasmInstanceCount: window.__plv2.wasmInstanceCount || 0,
          wasmPaths: window.__plv2.wasmPaths || null,
          wrapAttempts: window.__plv2.wrapAttempts || [],
          exportProxyGets: window.__plv2.exportProxyGets || [],
          exportKeys: window.__plv2.exportKeys || null,
          instanceShape: window.__plv2.instanceShape || null,
          importCalls: window.__plv2.importCalls || [],
          importsShape: window.__plv2.importsShape || null,
          wrapImportsCount: window.__plv2.wrapImportsCount || 0,
          liveSnapshot: liveSnap,
          allocs: window.__plv2.allocLog.slice(0, 50),
          setHistoryTail: window.__plv2.setLog.slice(-100).map(function (s) {
            return { id: s.id, offset: s.offset, srcLen: s.srcLen, bufLen: s.bufLen };
          }),
          docURL: document.URL,
        });
      `,
      timeout: 5000,
    },
  });
  const raw = String(r.evaluationResult || "{}");
  let info: any;
  try { info = JSON.parse(raw); } catch (e) { info = { parseErr: raw.slice(0, 100) }; }
  console.log(
    `step ${i}: ready=${info.captureReady} allocs=${info.allocCount} sets=${info.setCount} ` +
    `cbFired=${info.callbackFired} postLen=${info.postBodyLen || 0} ` +
    `snaps=S${info.snapshotAtSend?.length ?? 0}/P${info.snapshotAtPreNav?.length ?? 0}/C${info.atCallback?.length ?? 0}/L${info.liveSnapshot?.length ?? 0} ` +
    `url=${String(info.docURL || "").slice(0, 50)}`,
  );
  // Retain the last non-wiped state (which has the real data)
  if (!info.wiped && info.allocCount !== undefined) {
    lastDump = info;
  }
  if (info.wiped) {
    finalState = info;
    break;
  }
  if (info.snapshotAtSend?.length > 0 || info.snapshotAtPreNav?.length > 0 || info.callbackFired) {
    // Keep going one more iteration to catch any post-POST state, then exit.
    finalState = info;
    if (info.callbackFired) {
      // Do one more probe so the VM can run its response handler / nav hook.
      const r2 = await runtime.render({
        scriptTimeout: 800,
        skipExtraction: true,
        evaluation: { expression: "return document.URL", timeout: 500 },
      });
      const u = String(r2.evaluationResult || "");
      if (u.indexOf("/captcha/") >= 0) break;
    }
  }
  await new Promise((r) => setTimeout(r, 150));
}

await runtime.close();
const parsed = lastDump ?? {};

console.log("\n=== SUMMARY ===");
console.log(`allocs tracked:         ${parsed.allocs?.length ?? 0}`);
console.log(`total .set() calls:     ${parsed.setCount ?? 0}`);
console.log(`callback fired:         ${parsed.callbackFired ?? false}`);
console.log(`POST body len:          ${parsed.postBodyLen ?? 0}`);
console.log(`preNav URL:             ${parsed.preNavUrl ?? "(none)"}`);

const plv2 = parsed.capturedPayload?.plv2 ?? null;
const plv3 = parsed.capturedPayload?.plv3 ?? null;
if (plv2 || plv3) {
  console.log(`plv2 length:            ${plv2 ? plv2.length : "null"}`);
  console.log(`plv3 length:            ${plv3 ? plv3.length : "null"}`);
}

const buckets: Array<{ label: string; items: any[] }> = [
  { label: "atSend", items: parsed.snapshotAtSend ?? [] },
  { label: "atPreNav", items: parsed.snapshotAtPreNav ?? [] },
  { label: "atCallback", items: parsed.atCallback ?? [] },
  { label: "live", items: parsed.liveSnapshot ?? [] },
];
for (const { label, items } of buckets) {
  for (const b of items) {
    if (!b.bytes || b.nonZeroCount < 50) continue;
    const file = `/tmp/plv2-our-${label}-buf${b.id}-size${b.size}.bin`;
    fs.writeFileSync(file, Buffer.from(b.bytes));
    console.log(`  wrote ${file} (nonZero=${b.nonZeroCount})`);
  }
}

fs.writeFileSync(
  "/tmp/plv2-capture-summary.json",
  JSON.stringify(
    {
      captured: parsed.capturedPayload,
      postBodyLen: parsed.postBodyLen,
      postBody: parsed.postBody,
      allocs: parsed.allocs,
      preNavUrl: parsed.preNavUrl,
      setHistoryTail: parsed.setHistoryTail,
      wasmCalls: parsed.wasmCalls,
      wasmDiag: parsed.wasmDiag,
      wasmInstanceCount: parsed.wasmInstanceCount,
      wasmPaths: parsed.wasmPaths,
      wrapAttempts: parsed.wrapAttempts,
      exportProxyGets: parsed.exportProxyGets,
      exportKeys: parsed.exportKeys,
      instanceShape: parsed.instanceShape,
      importCalls: parsed.importCalls,
      importsShape: parsed.importsShape,
      wrapImportsCount: parsed.wrapImportsCount,
      finalState: { docURL: finalState?.docURL },
    },
    null,
    2,
  ),
);
console.log(`  wrote /tmp/plv2-capture-summary.json`);
if (parsed.wasmCalls && parsed.wasmCalls.length > 0) {
  console.log(`\n=== wasm calls (${parsed.wasmCalls.length}) ===`);
  for (const call of parsed.wasmCalls.slice(0, 20)) {
    console.log(`  ${call.name}(args=${JSON.stringify(call.args)} argLen=${call.argLen}) memSnapLen=${call.memSnapLen} elapsed=${call.elapsedMs?.toFixed?.(2)}ms`);
  }
}

process.exit(0);
