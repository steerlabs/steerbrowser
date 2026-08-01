/*
 * DataDome plv2 plaintext probe — paste-into-DevTools version
 *
 * USAGE (in your actual /Applications/Google Chrome.app/, no flags, no puppeteer):
 *
 *   1. Open Chrome normally.
 *   2. Navigate to https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco
 *      but WAIT — don't let it load yet. Open DevTools (Cmd-Opt-I) FIRST. Then
 *      in a fresh tab go to about:blank, open DevTools there, switch to the
 *      "Sources" tab, enable "Pause on Exceptions" → actually no, forget that.
 *   3. Easiest: open DevTools on about:blank. Paste this entire file into the
 *      console and press enter. You'll see "plv2 probe armed".
 *   4. In the SAME tab's URL bar, now navigate to the yelp URL.
 *   5. Wait ~10 seconds for the DataDome interstitial to run.
 *   6. In DevTools console, run:
 *         JSON.stringify(window.__plv2CaptureDump())
 *      and copy the whole output.
 *   7. Paste the output into /tmp/chrome-plv2-capture.json on the test machine.
 *
 * What this captures:
 *   - Every Uint8Array allocation ≥200 bytes, with its final contents snapshot
 *     just before `interstitialCallback(payload)` fires (the last moment
 *     before the SDK POSTs the plv2).
 *   - The plv2 and plv3 base64 strings from the payload.
 *   - The outbound XHR POST body string.
 *
 * This runs in a REAL user Chrome: no automation flags, no chrome-for-testing
 * binary, no remote-debugging-port, no puppeteer. The hooks are pure-JS user-
 * space monkey-patching that any webpage could do.
 */
(function installPlv2Probe() {
  if (window.__plv2Installed) {
    console.log("[plv2 probe] already installed");
    return;
  }
  window.__plv2Installed = true;
  window.__plv2 = {
    allocLog: [],
    buffers: new Map(),
    nextId: 1,
    callbackFired: false,
    capturedPayload: null,
    postBody: null,
    postBodyLen: 0,
    snapshotAtSend: null,
    snapshotAtCallback: null,
    snapshotAtPreNav: null,
    preNavUrl: null,
  };

  function bufToArr(u8) {
    try {
      return Array.from(u8);
    } catch (e) {
      return [];
    }
  }

  function snapshotAll() {
    const result = [];
    window.__plv2.buffers.forEach(function (rec, id) {
      try {
        const bytes = bufToArr(rec.inst);
        const nonZero = bytes.filter(function (b) {
          return b !== 0;
        }).length;
        if (nonZero > 50) {
          result.push({ id: id, size: rec.size, nonZeroCount: nonZero, bytes: bytes });
        }
      } catch (e) {}
    });
    return result;
  }

  // Patch Uint8Array so every >=200-byte allocation is retained for later snapshot.
  const origU8 = window.Uint8Array;
  const plv2IdSymbol = Symbol.for("__plv2_id");
  const Wrapped = new Proxy(origU8, {
    construct: function (target, args) {
      const inst = Reflect.construct(target, args, target);
      try {
        const size = inst.length;
        if (size >= 200) {
          const id = window.__plv2.nextId++;
          window.__plv2.buffers.set(id, { inst: inst, size: size });
          window.__plv2.allocLog.push({ id: id, size: size, t: Date.now() });
          try {
            inst[plv2IdSymbol] = id;
          } catch (e) {}
        }
      } catch (e) {}
      return inst;
    },
  });
  window.Uint8Array = Wrapped;

  // Intercept interstitialCallback setter — captures the final {plv2, plv3}.
  // We also take a buffer snapshot AT THIS MOMENT (before encrypt-in-place
  // overwrites the plaintext).
  let cbHooked = false;
  try {
    Object.defineProperty(window, "interstitialCallback", {
      configurable: true,
      get: function () {
        return window.__plv2InterstitialCbReal;
      },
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

  // Intercept XHR send — capture POST body at wire level.
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__trackedUrl = url;
      this.__trackedMethod = method;
      return origOpen.apply(this, arguments);
    };
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (
          typeof body === "string" &&
          this.__trackedUrl &&
          this.__trackedUrl.indexOf("/interstitial/") >= 0
        ) {
          window.__plv2.postBody = body;
          window.__plv2.postBodyLen = body.length;
          window.__plv2.snapshotAtSend = snapshotAll();
        }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  } catch (e) {}

  // Intercept location.replace — last snapshot before the interstitial
  // navigates to /captcha/ and wipes the realm.
  try {
    const origReplace = window.location.replace.bind(window.location);
    window.location.replace = function (url) {
      try {
        window.__plv2.preNavUrl = String(url);
        window.__plv2.snapshotAtPreNav = snapshotAll();
      } catch (e) {}
      return origReplace(url);
    };
  } catch (e) {}

  // Exposed dumper: call window.__plv2CaptureDump() to JSON-serialize.
  window.__plv2CaptureDump = function () {
    const result = {
      captured: window.__plv2.capturedPayload,
      postBody: window.__plv2.postBody,
      postBodyLen: window.__plv2.postBodyLen,
      preNavUrl: window.__plv2.preNavUrl,
      snapshotAtSend: window.__plv2.snapshotAtSend,
      snapshotAtCallback: window.__plv2.snapshotAtCallback,
      snapshotAtPreNav: window.__plv2.snapshotAtPreNav,
      liveSnapshot: snapshotAll(),
      allocs: window.__plv2.allocLog,
      userAgent: navigator.userAgent,
      timestamp: Date.now(),
    };
    // Estimate size; if it's >10MB the dev tools console will crash — split.
    const json = JSON.stringify(result);
    console.log(
      "[plv2 probe] dump size ~" + (json.length / 1024).toFixed(1) + " KB. " +
      "allocs=" + result.allocs.length +
      ", atSend=" + (result.snapshotAtSend ? result.snapshotAtSend.length : 0) +
      ", atCallback=" + (result.snapshotAtCallback ? result.snapshotAtCallback.length : 0) +
      ", atPreNav=" + (result.snapshotAtPreNav ? result.snapshotAtPreNav.length : 0) +
      ", live=" + result.liveSnapshot.length +
      ", plv2len=" + (result.captured && result.captured.plv2 ? result.captured.plv2.length : 0),
    );
    return result;
  };

  console.log(
    "[plv2 probe] armed. Navigate to yelp.com now. When the interstitial finishes " +
    "(you'll see the page either load or show a captcha), run:\n  " +
    "copy(JSON.stringify(window.__plv2CaptureDump()))\n" +
    "to put the capture on the clipboard, then paste into /tmp/chrome-plv2-capture.json.",
  );
})();
