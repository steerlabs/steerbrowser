process.env.STEER_CANVAS_2D_BACKEND = "native";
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
if (!config) process.exit(1);
const ddCookie = jar.getCookies().find((c) => c.name === "datadome")?.value || config.cookie || "";
const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(ddCookie)}&referer=${encodeURIComponent(target)}&s=${config.s ?? ""}${config.e ? `&e=${config.e}` : ""}&b=${config.b ?? ""}&dm=cd`;
const resp = await engineFetch(url, { profile, cookieJar: jar, referrer: target, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const interHtml = await resp.response.text();

// Install a Proxy wrapper on a dummy "shadow window" — not on the real window.
// The VM pushes window on its stack via A[4727], then reads properties.
// If we intercept the `=` assignment that sets window, we can substitute
// a Proxy. But window is usually non-writable. So we use a recursive Proxy
// that wraps every returned object.
//
// Approach: Proxy document.documentElement into a container that records
// what the VM reads from it on a per-call basis.
const captureShim = `<script>
window.__steerCaptureShimRan = "yes";
(function(){
  if (!window.__steerVmTrace) {
    window.__steerVmTrace = { gets: [], calls: [], patchedCount: 0, firstOrigin: location.origin };
  }
  var trace = window.__steerVmTrace;
  function log(label) {
    try {
      trace.gets.push(label);
      if (trace.gets.length > 50000) trace.gets.shift();
    } catch(e) {}
  }
  function patch(obj, propName, label) {
    try {
      var desc = Object.getOwnPropertyDescriptor(obj, propName);
      if (!desc) return false;
      if (desc.get) {
        var origGet = desc.get;
        Object.defineProperty(obj, propName, {
          configurable: true,
          enumerable: desc.enumerable,
          get: function() {
            log(label);
            return origGet.call(this);
          },
          set: desc.set,
        });
        trace.patchedCount++;
        return true;
      }
      if (desc.value !== undefined || desc.hasOwnProperty("value")) {
        var cached = desc.value;
        Object.defineProperty(obj, propName, {
          configurable: true,
          enumerable: desc.enumerable,
          get: function() { log(label); return cached; },
          set: function(v){ cached = v; },
        });
        trace.patchedCount++;
        return true;
      }
    } catch(e) {}
    return false;
  }
  var navKeys = ["userAgent","platform","vendor","vendorSub","language","languages","hardwareConcurrency","deviceMemory","webdriver","plugins","mimeTypes","userAgentData","permissions","mediaDevices","serviceWorker","storage","clipboard","credentials","connection","onLine","maxTouchPoints","cookieEnabled","productSub","doNotTrack","appCodeName","appName","appVersion","product","pdfViewerEnabled","geolocation","javaEnabled","getBattery","sendBeacon","mediaSession","wakeLock","bluetooth","usb","xr","virtualKeyboard","keyboard","presentation","scheduling","scheduler","locks","gpu","hid","serial","login","unregisterProtocolHandler","registerProtocolHandler","contacts","getGamepads","canShare","share"];
  var nav = navigator;
  var protos = [nav, Object.getPrototypeOf(nav), Object.getPrototypeOf(Object.getPrototypeOf(nav))].filter(Boolean);
  for (var pi = 0; pi < protos.length; pi++) {
    var p = protos[pi];
    for (var ki = 0; ki < navKeys.length; ki++) {
      var k = navKeys[ki];
      patch(p, k, "navigator." + k);
    }
  }

  var winKeys = ["Worker","OffscreenCanvas","crypto","performance","screen","chrome","fetch","XMLHttpRequest","WebGLRenderingContext","WebGL2RenderingContext","AudioContext","OfflineAudioContext","Notification","PushManager","indexedDB","localStorage","sessionStorage","caches","devicePixelRatio","innerWidth","innerHeight","outerWidth","outerHeight","screenX","screenY","screenLeft","screenTop","scrollX","scrollY","pageXOffset","pageYOffset","history","document","location","origin","isSecureContext","crossOriginIsolated","navigator","opener","parent","top","self","frames","visualViewport","event","speechSynthesis","SpeechSynthesisUtterance","SpeechRecognition","webkitSpeechRecognition","Intl","Date","Math","JSON","Proxy","Reflect","Promise","ArrayBuffer","DataView","Uint8Array","Uint16Array","Uint32Array","Float32Array","Float64Array","Int8Array","Int16Array","Int32Array","BigInt","BigInt64Array","BigUint64Array","SharedArrayBuffer","Atomics","WeakRef","FinalizationRegistry","WebAssembly","requestIdleCallback","requestAnimationFrame","cancelAnimationFrame","setTimeout","setInterval","queueMicrotask","structuredClone","reportError","origin","trustedTypes","scrollbars","locationbar","menubar","personalbar","statusbar","toolbar","getComputedStyle","getSelection","matchMedia","CSS","CSSStyleSheet","DocumentFragment","HTMLElement","HTMLCanvasElement","HTMLImageElement","Blob","File","FileReader","URL","URLSearchParams","TextEncoder","TextDecoder","FormData","Headers","Request","Response","AbortController","WebSocket","EventSource","BroadcastChannel","MessageChannel","MessagePort","TransferableObject","CustomEvent","Event","EventTarget","Element","Node"];
  for (var wi = 0; wi < winKeys.length; wi++) {
    patch(window, winKeys[wi], "window." + winKeys[wi]);
  }

  // Patch document surface
  var docKeys = ["cookie","referrer","title","URL","domain","location","documentElement","body","head","forms","images","links","scripts","readyState","characterSet","contentType","createElement","createElementNS","createTextNode","getElementById","getElementsByClassName","getElementsByTagName","querySelector","querySelectorAll","hidden","visibilityState","hasFocus"];
  for (var di = 0; di < docKeys.length; di++) {
    patch(Document.prototype, docKeys[di], "document." + docKeys[di]);
    patch(document, docKeys[di], "document." + docKeys[di]);
  }

  // Patch screen
  var screenKeys = ["width","height","availWidth","availHeight","colorDepth","pixelDepth","availLeft","availTop","orientation","isExtended"];
  for (var si = 0; si < screenKeys.length; si++) {
    patch(screen, screenKeys[si], "screen." + screenKeys[si]);
  }

  // Patch canvas ctx methods by wrapping HTMLCanvasElement.prototype.getContext
  try {
    var origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type) {
      log("canvas.getContext(" + type + ")");
      return origGetContext.apply(this, arguments);
    };
  } catch(e) {}

  // Detect Function.prototype.toString calls (common fingerprint probe)
  try {
    var origFnToString = Function.prototype.toString;
    Function.prototype.toString = function() {
      try {
        var name = this.name || "anonymous";
        log("Function.toString(" + name + ")");
      } catch(e) {}
      return origFnToString.apply(this, arguments);
    };
  } catch(e) {}

  // Hook JSON.stringify to capture fingerprint plaintext before encryption
  try {
    var origStringify = JSON.stringify;
    window.__steerStringifyCaptures = [];
    JSON.stringify = function(value, replacer, space) {
      try {
        var r = origStringify.apply(this, arguments);
        if (r && typeof r === "string" && r.length > 80 && r.length < 20000 && r.charAt(0) === "{") {
          window.__steerStringifyCaptures.push(r);
          if (window.__steerStringifyCaptures.length > 40) window.__steerStringifyCaptures.shift();
          log("JSON.stringify(len=" + r.length + ") prefix=" + r.slice(0, 80));
        }
        return r;
      } catch(e) { return origStringify.apply(this, arguments); }
    };
  } catch(e) {}

  // Hook Uint8Array construction to capture encryption buffers
  try {
    var origU8 = window.Uint8Array;
    window.__steerUint8Captures = [];
    window.__steerLargeU8s = [];
    window.Uint8Array = new Proxy(origU8, {
      construct: function(target, args) {
        var inst = Reflect.construct(target, args, target);
        try {
          if (typeof args[0] === "string" || args[0] instanceof Array) {
            var info = { length: inst.length, source: typeof args[0] === "string" ? args[0].slice(0, 30) : "array[" + args[0].length + "]" };
            window.__steerUint8Captures.push(info);
            if (window.__steerUint8Captures.length > 40) window.__steerUint8Captures.shift();
            log("Uint8Array(" + info.source + "):" + info.length);
          } else if (typeof args[0] === "number" && args[0] > 200) {
            log("Uint8Array(" + args[0] + ")");
            // Track buffers of fingerprint size (3000-8000 bytes)
            if (args[0] >= 300 && args[0] <= 10000) {
              window.__steerLargeU8s.push({ ctor: args[0], time: Date.now(), inst: inst });
              if (window.__steerLargeU8s.length > 30) window.__steerLargeU8s.shift();
            }
          }
        } catch(e) {}
        return inst;
      },
    });
  } catch(e) {}

  // Hook TextEncoder — likely used to encode UTF-8 strings for crypto
  try {
    window.__steerTextEncoderCaptures = [];
    if (typeof TextEncoder !== "undefined") {
      var origTEEncode = TextEncoder.prototype.encode;
      TextEncoder.prototype.encode = function(s) {
        var r = origTEEncode.apply(this, arguments);
        try {
          if (typeof s === "string" && s.length > 30) {
            window.__steerTextEncoderCaptures.push({
              inLen: s.length,
              outLen: r.length,
              input: s.slice(0, 20000),
            });
            if (window.__steerTextEncoderCaptures.length > 30) window.__steerTextEncoderCaptures.shift();
            log("TextEncoder.encode(len=" + s.length + ") " + s.slice(0, 50));
          }
        } catch(e) {}
        return r;
      };
    }
  } catch(e) {}

  // Hook btoa/atob to capture base64 input/output
  try {
    window.__steerBase64Captures = { encodes: [], decodes: [] };
    var origBtoa = window.btoa;
    window.btoa = function(s) {
      try {
        var str = String(s);
        window.__steerBase64Captures.encodes.push({
          inLen: str.length,
          in: str.slice(0, 400),
          charCodes: str.length < 200 ? Array.from(str).slice(0, 100).map(function(c){return c.charCodeAt(0);}) : null,
        });
        if (window.__steerBase64Captures.encodes.length > 30) window.__steerBase64Captures.encodes.shift();
        log("btoa(len=" + str.length + ") " + str.slice(0, 60));
      } catch(e) {}
      return origBtoa.apply(this, arguments);
    };
    var origAtob = window.atob;
    window.atob = function(s) {
      try {
        var str = String(s);
        log("atob(len=" + str.length + ") " + str.slice(0, 60));
      } catch(e) {}
      return origAtob.apply(this, arguments);
    };
  } catch(e) {}

  // Hook String.fromCharCode which is common in byte->string conversion
  try {
    var origFromCC = String.fromCharCode;
    window.__steerFromCCCaptures = [];
    String.fromCharCode = function() {
      var r = origFromCC.apply(this, arguments);
      try {
        if (arguments.length > 20 && arguments.length < 8000) {
          window.__steerFromCCCaptures.push({
            argsLen: arguments.length,
            preview: r.slice(0, 400),
          });
          if (window.__steerFromCCCaptures.length > 30) window.__steerFromCCCaptures.shift();
        }
      } catch(e) {}
      return r;
    };
  } catch(e) {}

  // Hook Array.prototype.join — often used to build plaintext strings
  try {
    var origJoin = Array.prototype.join;
    window.__steerJoinCaptures = [];
    window.__steerLargestJoin = null;
    Array.prototype.join = function(sep) {
      var r = origJoin.apply(this, arguments);
      try {
        if (this && typeof r === "string" && r.length > 100) {
          // Only save if this array contains numeric (byte) values
          var looksLikeBytes = sep === undefined && this.length > 30 && typeof this[0] === "number" && this[0] >= 0 && this[0] <= 255;
          if (looksLikeBytes) {
            // Track the LARGEST byte-array join we see
            if (!window.__steerLargestJoin || this.length > window.__steerLargestJoin.thisLen) {
              window.__steerLargestJoin = {
                len: r.length,
                sep: String(sep),
                thisLen: this.length,
                bytes: Array.from(this).slice(0, 10000),
              };
            }
          }
          if (r.length < 20000) {
            window.__steerJoinCaptures.push({
              len: r.length,
              sep: String(sep),
              thisLen: this.length,
              preview: r.slice(0, 400),
              looksLikeBytes: looksLikeBytes,
            });
            if (window.__steerJoinCaptures.length > 60) window.__steerJoinCaptures.shift();
          }
        }
      } catch(e) {}
      return r;
    };
  } catch(e) {}

  // Hook interstitialCallback — called by the VM with plv2/plv3 payload
  try {
    var cbHooked = false;
    Object.defineProperty(window, "interstitialCallback", {
      configurable: true,
      get: function() { return window.__interstitialCbReal; },
      set: function(fn) {
        if (!cbHooked) {
          cbHooked = true;
          window.__interstitialCbReal = function(payload, cb) {
            try {
              window.__steerCapturedPayload = {
                type: typeof payload,
                isObject: typeof payload === "object",
                plv2: payload && typeof payload === "object" ? (payload.plv2 || null) : null,
                plv3: payload && typeof payload === "object" ? (payload.plv3 || null) : null,
                raw: typeof payload === "string" ? payload : null,
                plv2Length: payload && payload.plv2 ? String(payload.plv2).length : -1,
                plv3Length: payload && payload.plv3 ? String(payload.plv3).length : -1,
                keys: payload && typeof payload === "object" ? Object.keys(payload) : [],
                capturedAt: Date.now(),
              };
              log("CAPTURED_INTERSTITIAL_PAYLOAD plv2=" + (payload && payload.plv2 ? String(payload.plv2).slice(0, 80) : "null") + " plv3=" + (payload && payload.plv3 ? String(payload.plv3).slice(0, 80) : "null"));
            } catch(e) { log("CAPTURE_ERROR: " + e.message); }
            return fn.apply(this, arguments);
          };
        }
      },
    });
  } catch(e) {}

  // Hook XHR send to capture POST body
  try {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      this._trackedMethod = method;
      this._trackedUrl = url;
      return origXhrOpen.apply(this, arguments);
    };
    var origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function(body) {
      try {
        log("XHR " + (this._trackedMethod || "?") + " " + (this._trackedUrl || "?") + " body.length=" + (body ? String(body).length : 0));
        if (body && typeof body === "string") {
          window.__steerCapturedPostBody = body;
          log("XHR_BODY_PREFIX=" + body.slice(0, 500));
        }
      } catch(e) {}
      return origXhrSend.apply(this, arguments);
    };
  } catch(e) {}

  // Hook Reflect.get so bypass attempts are captured
  try {
    var origReflectGet = Reflect.get;
    Reflect.get = function(target, prop) {
      try {
        var tname = target && target.constructor && target.constructor.name ? target.constructor.name : (typeof target);
        log("Reflect.get(" + tname + ", " + String(prop) + ")");
      } catch(e) {}
      return origReflectGet.apply(this, arguments);
    };
  } catch(e) {}

  // Hook Object.getOwnPropertyDescriptor so descriptor probing is captured
  try {
    var origGetOPD = Object.getOwnPropertyDescriptor;
    Object.getOwnPropertyDescriptor = function(obj, prop) {
      try {
        var tname = obj && obj.constructor && obj.constructor.name ? obj.constructor.name : (typeof obj);
        log("getOwnPropertyDescriptor(" + tname + ", " + String(prop) + ")");
      } catch(e) {}
      return origGetOPD.apply(this, arguments);
    };
  } catch(e) {}

  // Hook error stack — SDK often uses new Error().stack to identify iframe/extensions
  try {
    var origErrorDescStack = Object.getOwnPropertyDescriptor(Error.prototype, "stack");
    if (origErrorDescStack && origErrorDescStack.get) {
      var errGet = origErrorDescStack.get;
      Object.defineProperty(Error.prototype, "stack", {
        configurable: true,
        get: function() { log("Error.stack"); return errGet.call(this); },
      });
    } else {
      // Wrap Error constructor call to log stack access on instances
      try {
        var origStackDesc = Object.getOwnPropertyDescriptor(new Error(), "stack");
        if (origStackDesc) log("Error.stack.probeExisted");
      } catch(e) {}
    }
  } catch(e) {}

  // Probe toString on navigator/location/document
  try {
    var origObjToString = Object.prototype.toString;
    Object.prototype.toString = function() {
      try {
        var tag = origObjToString.call(this);
        if (tag === "[object Navigator]" || tag === "[object Window]" || tag === "[object Location]" || tag === "[object Document]") {
          log("toString:" + tag);
        }
      } catch(e) {}
      return origObjToString.apply(this, arguments);
    };
  } catch(e) {}

  // Probe WebGL getParameter
  try {
    if (typeof WebGLRenderingContext !== "undefined") {
      var origGP = WebGLRenderingContext.prototype.getParameter;
      WebGLRenderingContext.prototype.getParameter = function(p) {
        log("webgl.getParameter(" + p + ")");
        return origGP ? origGP.apply(this, arguments) : undefined;
      };
    }
    if (typeof WebGL2RenderingContext !== "undefined") {
      var origGP2 = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function(p) {
        log("webgl2.getParameter(" + p + ")");
        return origGP2 ? origGP2.apply(this, arguments) : undefined;
      };
    }
  } catch(e) {}

  // Wrap location to probe sub-property reads
  try {
    var origLoc = window.location;
    var locProxy = new Proxy(origLoc, {
      get: function(t, p) {
        log("location." + String(p));
        var v = Reflect.get(t, p, t);
        if (typeof v === "function") return v.bind(t);
        return v;
      },
      set: function(t, p, v) {
        log("location.set." + String(p));
        t[p] = v;
        return true;
      },
    });
    try {
      Object.defineProperty(window, "location", {
        configurable: true,
        get: function() { log("location:get"); return locProxy; },
      });
    } catch(e) {
      try { window.location = locProxy; } catch(e2) {}
    }
  } catch(e) {}

  // Probe document surface sub-property reads
  try {
    var docKeysDeep = ["cookie","referrer","title","URL","documentURI","domain","origin","baseURI","location","documentElement","body","head","forms","images","links","scripts","readyState","characterSet","contentType","hidden","visibilityState","currentScript","activeElement","designMode","compatMode","lastModified","styleSheets","implementation","inputEncoding","defaultView"];
    for (var dki = 0; dki < docKeysDeep.length; dki++) {
      patch(document, docKeysDeep[dki], "doc." + docKeysDeep[dki]);
    }
    var docMethods = ["hasFocus","createElement","createElementNS","createTextNode","createEvent","createRange","getElementById","getElementsByClassName","getElementsByTagName","getElementsByName","querySelector","querySelectorAll","getSelection","elementFromPoint","write","writeln","open","close","getAnimations","adoptNode","importNode"];
    for (var dmi = 0; dmi < docMethods.length; dmi++) {
      var dmName = docMethods[dmi];
      try {
        if (typeof document[dmName] === "function") {
          (function(n){
            var orig = document[n];
            document[n] = function() {
              var args = [];
              for (var a = 0; a < arguments.length && a < 3; a++) {
                try { args.push(typeof arguments[a] === "string" ? arguments[a].slice(0,200) : String(arguments[a]).slice(0,100)); } catch(e){ args.push("?"); }
              }
              log("doc." + n + "(" + args.join(",") + ")");
              return orig.apply(this, arguments);
            };
          })(dmName);
        }
      } catch(e) {}
    }

    // Probe getComputedStyle — THE central CSS fingerprinting sink
    try {
      var origGCS = window.getComputedStyle;
      window.getComputedStyle = function(el, pseudo) {
        var tag = el && el.tagName ? el.tagName.toLowerCase() : "?";
        var cls = el && el.className ? String(el.className).slice(0,30) : "";
        log("getComputedStyle(" + tag + (cls ? "." + cls : "") + "," + (pseudo||"null") + ")");
        var cs = origGCS.apply(this, arguments);
        try {
          return new Proxy(cs, {
            get: function(t, p) {
              var v = Reflect.get(t, p, t);
              if (typeof p === "string") {
                var vs = typeof v === "string" ? v : (typeof v === "function" ? "fn" : JSON.stringify(v));
                log("style." + p + "=" + String(vs).slice(0, 80));
              }
              if (typeof v === "function") return v.bind(t);
              return v;
            },
          });
        } catch(e) { return cs; }
      };
    } catch(e) {}

    // Probe CSSStyleSheet.insertRule / innerHTML of style elements
    try {
      if (typeof HTMLStyleElement !== "undefined") {
        var origStyleInnerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
        if (origStyleInnerHTML && origStyleInnerHTML.set) {
          var origSet = origStyleInnerHTML.set;
          Object.defineProperty(Element.prototype, "innerHTML", {
            configurable: true,
            get: origStyleInnerHTML.get,
            set: function(v) {
              try {
                if (this.tagName === "STYLE") {
                  var str = String(v || "");
                  log("style.innerHTML<=" + str.slice(0, 300));
                }
              } catch(e) {}
              return origSet.call(this, v);
            },
          });
        }
      }
    } catch(e) {}

    // Probe setAttribute on elements
    try {
      var origSetAttr = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function(name, value) {
        try {
          var tag = this.tagName ? this.tagName.toLowerCase() : "?";
          log("setAttr(" + tag + "," + String(name) + "=" + String(value).slice(0, 200) + ")");
        } catch(e) {}
        return origSetAttr.apply(this, arguments);
      };
    } catch(e) {}

    // Probe HTMLElement offset* and client* layout properties
    try {
      var layoutProps = ["offsetLeft","offsetTop","offsetWidth","offsetHeight","offsetParent","clientLeft","clientTop","clientWidth","clientHeight","scrollLeft","scrollTop","scrollWidth","scrollHeight","innerText","outerText","innerHTML","outerHTML"];
      for (var lpi = 0; lpi < layoutProps.length; lpi++) {
        var lpName = layoutProps[lpi];
        (function(n){
          try {
            var desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, n) || Object.getOwnPropertyDescriptor(Element.prototype, n);
            if (!desc || !desc.get) return;
            var og = desc.get;
            Object.defineProperty(HTMLElement.prototype, n, {
              configurable: true,
              enumerable: desc.enumerable,
              get: function() {
                var v = og.call(this);
                try {
                  var tag = this.tagName ? this.tagName.toLowerCase() : "?";
                  var cls = this.className ? "." + String(this.className).slice(0, 20) : "";
                  var id = this.id ? "#" + this.id : "";
                  log("elem." + n + "(" + tag + id + cls + ")=" + String(v).slice(0, 40));
                } catch(e) {}
                return v;
              },
              set: desc.set,
            });
          } catch(e) {}
        })(lpName);
      }
    } catch(e) {}

    // Probe getBoundingClientRect
    try {
      var origGBCR = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function() {
        try {
          var tag = this.tagName ? this.tagName.toLowerCase() : "?";
          var cls = this.className ? "." + String(this.className).slice(0, 20) : "";
          var id = this.id ? "#" + this.id : "";
          var r = origGBCR.apply(this, arguments);
          log("getBoundingClientRect(" + tag + id + cls + ")=" + (r ? JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height}) : "null"));
          return r;
        } catch(e) { return origGBCR.apply(this, arguments); }
      };
    } catch(e) {}

    // Probe getClientRects
    try {
      var origGCR = Element.prototype.getClientRects;
      Element.prototype.getClientRects = function() {
        try {
          var tag = this.tagName ? this.tagName.toLowerCase() : "?";
          var cls = this.className ? "." + String(this.className).slice(0, 20) : "";
          log("getClientRects(" + tag + cls + ")");
        } catch(e) {}
        return origGCR.apply(this, arguments);
      };
    } catch(e) {}

    // Probe createTextNode FULL content
    try {
      var origCTN = Document.prototype.createTextNode;
      Document.prototype.createTextNode = function(data) {
        try { log("createTextNode(" + String(data).slice(0, 1000) + ")"); } catch(e) {}
        return origCTN.apply(this, arguments);
      };
    } catch(e) {}

    // Probe appendChild on style and script elements
    try {
      var origAppendChild = Node.prototype.appendChild;
      Node.prototype.appendChild = function(child) {
        try {
          if (child && child.tagName === "STYLE") {
            log("appendChild(style, textContent=" + String(child.textContent || "").slice(0, 500) + ")");
          }
        } catch(e) {}
        return origAppendChild.apply(this, arguments);
      };
    } catch(e) {}
  } catch(e) {}

  // Probe Canvas 2D key methods
  try {
    if (typeof CanvasRenderingContext2D !== "undefined") {
      var canvasMethods = ["fillText","strokeText","getImageData","toDataURL","measureText","fillRect","strokeRect","arc","fill","stroke","beginPath","closePath","translate","rotate","scale","transform","setTransform","drawImage","putImageData"];
      for (var cmi = 0; cmi < canvasMethods.length; cmi++) {
        var cmname = canvasMethods[cmi];
        if (typeof CanvasRenderingContext2D.prototype[cmname] === "function") {
          (function(n){
            var orig = CanvasRenderingContext2D.prototype[n];
            CanvasRenderingContext2D.prototype[n] = function() {
              log("canvas2d." + n);
              return orig.apply(this, arguments);
            };
          })(cmname);
        }
      }
    }
    if (typeof HTMLCanvasElement !== "undefined") {
      var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function(type, q) {
        log("canvas.toDataURL(" + (type || "") + ")");
        return origToDataURL.apply(this, arguments);
      };
    }
  } catch(e) {}
})();
</script>`;

const parentShim = `<script>
(function(){
  function nav(u){try{window.location.replace(String(u));}catch(e){}}
  var SE=function(){var e=new Error("cross-origin");e.name="SecurityError";e.code=18;return e;};
  var loc=new Proxy({},{get:function(t,p){if(p==="assign"||p==="replace")return function(v){nav(v);};if(p==="href")throw SE();throw SE();},set:function(t,p,v){if(p==="href")nav(v);return true;}});
  var wt={postMessage:function(){},closed:false,length:0,location:loc};
  var allow={postMessage:1,closed:1,length:1,location:1,blur:1,focus:1,close:1,frames:1,opener:1,parent:1,self:1,top:1,window:1};
  var w=new Proxy(wt,{get:function(t,p){if(allow[p])return t[p];throw SE();}});
  wt.parent=w;wt.top=w;wt.self=w;wt.window=w;wt.frames=w;
  try{Object.defineProperty(window,"parent",{get:function(){return w;},configurable:true});}catch(e){}
  try{Object.defineProperty(window,"top",{get:function(){return w;},configurable:true});}catch(e){}
})();
</script>`;

console.log(`interHtml length: ${interHtml.length}`);
console.log(`contains <head>: ${interHtml.includes("<head>")}`);
console.log(`contains <head (with space): ${interHtml.includes("<head ")}`);
console.log(`first 300 chars of interHtml:`);
console.log(interHtml.slice(0, 300));
let shimmed = interHtml;
if (interHtml.includes("<head>")) {
  shimmed = interHtml.replace("<head>", "<head>" + captureShim + parentShim);
} else if (interHtml.includes("<html>")) {
  shimmed = interHtml.replace("<html>", "<html><head>" + captureShim + parentShim + "</head>");
} else {
  shimmed = captureShim + parentShim + interHtml;
}
console.log(`shimmed contains captureShim marker: ${shimmed.includes("__steerVmTrace")}`);
const runtime = new PageRuntime();
await runtime.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });

// Render the interstitial with very short script timeout to capture state
// before the SDK navigates to /captcha/
const stepResults: string[] = [];
for (let i = 0; i < 8; i++) {
  const stepResult = await runtime.render({
    scriptTimeout: 1500,
    captureNetwork: true,
    skipExtraction: true,
    evaluation: {
      expression: `return JSON.stringify({ i:${i}, captureRan: window.__steerCaptureShimRan || null, traceSize: window.__steerVmTrace ? window.__steerVmTrace.gets.length : -1, capturedPayload: window.__steerCapturedPayload || null, stringifyCaptures: window.__steerStringifyCaptures ? window.__steerStringifyCaptures.slice() : [], textEncoderCaptures: window.__steerTextEncoderCaptures ? window.__steerTextEncoderCaptures.slice() : [], largeU8sInfo: window.__steerLargeU8s ? window.__steerLargeU8s.map(function(u){ return { ctor: u.ctor, time: u.time, fullBytes: Array.from(u.inst), nonZeroCount: Array.from(u.inst).filter(function(b){return b!==0;}).length, totalLen: u.inst.length }; }) : [], docURL: document.URL })`,
      timeout: 500,
    },
  });
  const line = String(stepResult.evaluationResult);
  stepResults.push(line);
  try {
    const j = JSON.parse(line);
    console.log(`step ${i}: size=${j.traceSize} patched=${j.patchedCount} docURL=${String(j.docURL).slice(0,80)}`);
    if (j.freqs) {
      const arr = Object.entries(j.freqs as Record<string, number>).sort((a,b)=>b[1]-a[1]);
      console.log(`  top freqs:`);
      for (const [k,n] of arr.slice(0,30)) console.log(`    ${n}x  ${k}`);
    }
  } catch(e) {
    console.log(`step ${i}: ${line.slice(0, 300)}`);
  }
  await new Promise((r) => setTimeout(r, 200));
}

const result = { evaluationResult: stepResults[stepResults.length - 1] };
await runtime.close();

let stringifyCaps: string[] = [];
let capturedPayload: any = null;
let largestJoin: any = null;
let textEncoderCaptures: any[] = [];
let largeU8s: any[] = [];
for (const line of stepResults) {
  try {
    const j = JSON.parse(line);
    if (j?.capturedPayload) capturedPayload = j.capturedPayload;
    if (Array.isArray(j?.stringifyCaptures) && j.stringifyCaptures.length > stringifyCaps.length) stringifyCaps = j.stringifyCaptures;
    if (j?.largestJoin && (!largestJoin || j.largestJoin.thisLen > largestJoin.thisLen)) largestJoin = j.largestJoin;
    if (Array.isArray(j?.textEncoderCaptures) && j.textEncoderCaptures.length > textEncoderCaptures.length) textEncoderCaptures = j.textEncoderCaptures;
    if (Array.isArray(j?.largeU8sInfo) && j.largeU8sInfo.length > largeU8s.length) largeU8s = j.largeU8sInfo;
  } catch (e) {}
}

console.log(`\n=== CAPTURED PAYLOAD ===`);
if (capturedPayload) {
  console.log(`plv2 len=${capturedPayload.plv2Length} plv3 len=${capturedPayload.plv3Length}`);
}

console.log(`\n=== LARGEST byte array captured (size: ${largestJoin?.thisLen || "none"}) ===`);
if (largestJoin) {
  console.log(`  length: ${largestJoin.thisLen} bytes`);
}

console.log(`\n=== TextEncoder captures (${textEncoderCaptures.length}) ===`);
textEncoderCaptures.forEach((e, i) => {
  console.log(`--- #${i} inLen=${e.inLen} ---`);
  console.log(`  input: ${e.input}`);
});

console.log(`\n=== Large Uint8Array allocations (${largeU8s.length}) ===`);
import fs from "node:fs";
largeU8s.slice(-5).forEach((u, i) => {
  console.log(`--- U8 #${i} ctor=${u.ctor} totalLen=${u.totalLen} nonZeroCount=${u.nonZeroCount} ---`);
  if (u.fullBytes && u.nonZeroCount > 50) {
    let ascii = "";
    for (const b of u.fullBytes) {
      if (b >= 32 && b < 127) ascii += String.fromCharCode(b);
      else ascii += ".";
    }
    // Dump to /tmp/plv2-plaintext.bin for inspection
    try {
      fs.writeFileSync("/tmp/plv2-plaintext.bin", Buffer.from(u.fullBytes));
      fs.writeFileSync("/tmp/plv2-plaintext.ascii", ascii);
      console.log(`  dumped to /tmp/plv2-plaintext.bin and .ascii`);
    } catch (e) {}
    // Longest printable sequences (2+ chars)
    const matches = ascii.match(/[\x20-\x7e]{5,}/g) || [];
    const sortedUnique = Array.from(new Set(matches)).sort((a, b) => b.length - a.length);
    console.log(`  printable subsequences (top 30 by length):`);
    for (const s of sortedUnique.slice(0, 30)) {
      console.log(`    [${s.length}] "${s}"`);
    }
  }
});

// NOTE: old join samples display removed after refactor to largeU8s approach
([] as any[]).slice(0, 30).forEach((e: any, i: number) => {
  if (!e.looksLikeBytes) return;
  console.log(`--- #${i} thisLen=${e.thisLen} looksLikeBytes=${e.looksLikeBytes} ---`);
  console.log(`  preview: ${e.preview}`);
});
process.exit(0);
