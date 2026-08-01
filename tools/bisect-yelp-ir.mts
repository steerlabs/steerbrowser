/**
 * IR-code bisection: ablate each canvas primitive inside the DD SDK's 300×300
 * random scene and diff the /interstitial/ response IR code list.
 *
 * Strategy: the DD SDK issues canvas ops via the ctx proxy. Before the SDK
 * runs, install a "sink" that selectively turns some ops into no-ops based on
 * an env flag (STEER_ABLATE_PRIMITIVE). Run the full flow 6 times:
 *   baseline, -gradient, -shadow, -stroke, -bezier, -text
 * Compare IR lists.
 */

process.env.STEER_CANVAS_2D_BACKEND = "native";

import { fetchNavigationDocument, fetchSubResource } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile, getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { getXhrDebugLog, resetXhrDebugLog } from "../src/network/interceptor.js";

const target = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);

type AblateMode =
  | "none"
  | "gradient" | "shadow" | "stroke" | "bezier" | "text" | "everything" | "nuke-canvas"
  | "hash-nav" | "webdriver-true" | "kill-crypto"
  | "kill-webgl" | "kill-audio" | "kill-error-stack" | "kill-perf" | "kill-plugins"
  | "wrong-ua" | "wrong-platform" | "wrong-languages"
  | "kill-uad" | "kill-chrome"
  | "kill-mediadevices" | "kill-battery" | "kill-gamepad" | "kill-permissions"
  | "fix-function-tostring" | "kill-proxy" | "kill-toString" | "kill-storage" | "kill-location"
  | "kill-raf" | "kill-event-istrusted" | "kill-notification" | "fake-iframe-origin"
  | "fix-settimeout-id" | "fake-performance-origin" | "kill-iframe"
  | "fake-dom-rect" | "kill-intl" | "kill-history" | "fake-connection"
  | "spoof-userAgentData-brands" | "spoof-font-family"
  | "delete-webdriver" | "restore-native-toString" | "hide-chrome-runtime"
  | "match-real-deviceMemory" | "match-real-hardwareConcurrency"
  | "wipe-navigator-prototype-extras";

function ablationShim(mode: AblateMode): string {
  if (mode === "none") return "";
  // Wrap the 300×300 canvas's getContext output in a post-wrap Proxy that
  // selectively no-ops methods. Patch at the getContext RESULT layer, not
  // the prototype, because our native-canvas2d proxy sits between getContext
  // and the underlying prototype methods.
  const isDdCanvas = `(canvas) => canvas && canvas.width === 300 && canvas.height === 300`;
  const ablations: Record<Exclude<AblateMode, "none">, { opList: string[]; extra?: string }> = {
    gradient: { opList: ["fill", "fillRect", "__fillStyleObj"] },  // kill gradient fill
    shadow: { opList: ["__shadow"] },  // kill shadow setters
    stroke: { opList: ["stroke", "strokeRect", "strokeText"] },
    bezier: { opList: ["bezierCurveTo", "quadraticCurveTo"] },
    text: { opList: ["fillText", "strokeText"] },
    "everything": { opList: ["fill","fillRect","stroke","strokeRect","fillText","strokeText","drawImage","putImageData","arc","bezierCurveTo","quadraticCurveTo","lineTo","moveTo","rect","ellipse","closePath","__shadow","__fillStyleObj"] },
    "nuke-canvas": { opList: ["__getImageData"] },
    "hash-nav": { opList: [] },
    "webdriver-true": { opList: [] },
    "kill-crypto": { opList: [] },
    "kill-webgl": { opList: [] },
    "kill-audio": { opList: [] },
    "kill-error-stack": { opList: [] },
    "kill-perf": { opList: [] },
    "kill-plugins": { opList: [] },
    "wrong-ua": { opList: [] },
    "wrong-platform": { opList: [] },
    "wrong-languages": { opList: [] },
    "kill-uad": { opList: [] },
    "kill-chrome": { opList: [] },
    "kill-mediadevices": { opList: [] },
    "kill-battery": { opList: [] },
    "kill-gamepad": { opList: [] },
    "kill-permissions": { opList: [] },
    "fix-function-tostring": { opList: [] },
    "kill-proxy": { opList: [] },
    "kill-toString": { opList: [] },
    "kill-storage": { opList: [] },
    "kill-location": { opList: [] },
    "kill-raf": { opList: [] },
    "kill-event-istrusted": { opList: [] },
    "kill-notification": { opList: [] },
    "fake-iframe-origin": { opList: [] },
    "fix-settimeout-id": { opList: [] },
    "fake-performance-origin": { opList: [] },
    "kill-iframe": { opList: [] },
    "fake-dom-rect": { opList: [] },
    "kill-intl": { opList: [] },
    "kill-history": { opList: [] },
    "fake-connection": { opList: [] },
    "spoof-userAgentData-brands": { opList: [] },
    "spoof-font-family": { opList: [] },
    "delete-webdriver": { opList: [] },
    "restore-native-toString": { opList: [] },
    "hide-chrome-runtime": { opList: [] },
    "match-real-deviceMemory": { opList: [] },
    "match-real-hardwareConcurrency": { opList: [] },
    "wipe-navigator-prototype-extras": { opList: [] },
  };
  const { opList } = ablations[mode];
  const opJson = JSON.stringify(opList);
  // If opList is empty, don't patch prototype at all (avoids the 79037 tamper-detection signal).
  if (mode === "hash-nav") {
    return `<script>
(function(){
  try {
    Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 2, configurable: true });
    Object.defineProperty(navigator, "deviceMemory", { get: () => 2, configurable: true });
  } catch (e) {}
})();
</script>`;
  }
  if (mode === "webdriver-true") {
    return `<script>
(function(){
  try {
    Object.defineProperty(navigator, "webdriver", { get: () => true, configurable: true });
  } catch (e) {}
})();
</script>`;
  }
  if (mode === "kill-crypto") {
    return `<script>
(function(){
  try { window.crypto = undefined; } catch (e) {}
})();
</script>`;
  }
  const simpleScripts: Partial<Record<AblateMode, string>> = {
    "kill-webgl": `
      const proto = HTMLCanvasElement.prototype;
      const orig = proto.getContext;
      Object.defineProperty(proto, "getContext", {
        value: function(type, attrs) {
          if (String(type).toLowerCase().includes("webgl")) return null;
          return orig.call(this, type, attrs);
        },
        configurable: true, writable: true,
      });
    `,
    "kill-audio": `
      try { window.AudioContext = undefined; window.webkitAudioContext = undefined; window.OfflineAudioContext = undefined; } catch (e) {}
    `,
    "kill-error-stack": `
      const origErr = Error;
      Object.defineProperty(Error.prototype, "stack", { get: () => "", configurable: true });
    `,
    "kill-perf": `
      try { Object.defineProperty(performance, "now", { value: () => 0, configurable: true }); } catch (e) {}
    `,
    "kill-plugins": `
      try { Object.defineProperty(navigator, "plugins", { get: () => [], configurable: true }); } catch (e) {}
    `,
    "wrong-ua": `
      try { Object.defineProperty(navigator, "userAgent", { get: () => "FakeUA/1.0", configurable: true }); } catch (e) {}
    `,
    "wrong-platform": `
      try { Object.defineProperty(navigator, "platform", { get: () => "Linux i686", configurable: true }); } catch (e) {}
    `,
    "wrong-languages": `
      try { Object.defineProperty(navigator, "languages", { get: () => ["zh-CN"], configurable: true }); } catch (e) {}
    `,
    "kill-uad": `
      try { Object.defineProperty(navigator, "userAgentData", { get: () => undefined, configurable: true }); } catch (e) {}
    `,
    "kill-chrome": `
      try { window.chrome = undefined; } catch (e) {}
    `,
    "kill-mediadevices": `
      try { Object.defineProperty(navigator, "mediaDevices", { get: () => undefined, configurable: true }); } catch (e) {}
    `,
    "kill-battery": `
      try { Object.defineProperty(navigator, "getBattery", { get: () => undefined, configurable: true }); } catch (e) {}
    `,
    "kill-gamepad": `
      try { Object.defineProperty(navigator, "getGamepads", { get: () => undefined, configurable: true }); } catch (e) {}
    `,
    "kill-permissions": `
      try { Object.defineProperty(navigator, "permissions", { get: () => undefined, configurable: true }); } catch (e) {}
    `,
    "kill-proxy": `
      try { delete window.Proxy; } catch (e) {}
    `,
    "kill-toString": `
      const orig = Function.prototype.toString;
      Function.prototype.toString = function() { return "function () { [native code] }"; };
    `,
    "kill-storage": `
      try { window.localStorage = undefined; window.sessionStorage = undefined; window.indexedDB = undefined; } catch (e) {}
    `,
    "kill-location": `
      try { Object.defineProperty(window, "location", { get: () => ({href: "about:blank"}), configurable: true }); } catch (e) {}
    `,
    "kill-raf": `
      try { window.requestAnimationFrame = undefined; window.cancelAnimationFrame = undefined; } catch (e) {}
    `,
    "kill-event-istrusted": `
      try { Object.defineProperty(Event.prototype, "isTrusted", { get: () => false, configurable: true }); } catch (e) {}
    `,
    "kill-notification": `
      try { delete window.Notification; } catch (e) {}
    `,
    "fake-iframe-origin": `
      try { Object.defineProperty(document, "referrer", { get: () => "https://evil.test/", configurable: true }); } catch (e) {}
    `,
    "fix-settimeout-id": `
      try {
        const orig = window.setTimeout;
        window.setTimeout = function() { return orig.apply(this, arguments); };
      } catch (e) {}
    `,
    "fake-performance-origin": `
      try { Object.defineProperty(performance, "timeOrigin", { get: () => Date.now() - 1000000, configurable: true }); } catch (e) {}
    `,
    "kill-iframe": `
      try { Object.defineProperty(window, "top", { get: () => ({}), configurable: true }); } catch (e) {}
    `,
    "fake-dom-rect": `
      try {
        const orig = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function() {
          const r = orig.apply(this, arguments);
          return { ...r, x: 0, y: 0, width: 0, height: 0 };
        };
      } catch (e) {}
    `,
    "kill-intl": `
      try { window.Intl = undefined; } catch (e) {}
    `,
    "kill-history": `
      try { window.history = undefined; } catch (e) {}
    `,
    "fake-connection": `
      try { Object.defineProperty(navigator, "connection", { get: () => ({effectiveType: "slow-2g"}), configurable: true }); } catch (e) {}
    `,
    "spoof-userAgentData-brands": `
      try {
        Object.defineProperty(navigator, "userAgentData", {
          get: () => ({
            brands: [{ brand: "Firefox", version: "999" }],
            mobile: true,
            platform: "Android",
          }),
          configurable: true,
        });
      } catch (e) {}
    `,
    "spoof-font-family": `
      try {
        const orig = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "font");
        Object.defineProperty(CanvasRenderingContext2D.prototype, "font", {
          get: orig.get,
          set: function() { orig.set.call(this, "99px FakeFont"); },
          configurable: true,
        });
      } catch (e) {}
    `,
    "fix-function-tostring": `
      // Ensure Function.prototype.toString returns "[native code]" for our
      // injected functions — sometimes a bot tell.
      const orig = Function.prototype.toString;
      Function.prototype.toString = function() {
        try {
          const src = orig.call(this);
          if (src.includes("[native code]")) return src;
          return "function " + (this.name || "") + "() { [native code] }";
        } catch (e) { return orig.call(this); }
      };
    `,
    "delete-webdriver": `
      try { delete navigator.webdriver; delete Object.getPrototypeOf(navigator).webdriver; } catch (e) {}
    `,
    "restore-native-toString": `
      // Pretend every "patched" function still reports [native code].
      const orig = Function.prototype.toString;
      Function.prototype.toString = new Proxy(orig, {
        apply(target, thisArg, args) {
          try {
            const s = Reflect.apply(target, thisArg, args);
            if (typeof s === "string" && s.indexOf("[native code]") < 0) {
              return "function " + (thisArg.name || "") + "() { [native code] }";
            }
            return s;
          } catch (e) { return Reflect.apply(target, thisArg, args); }
        },
      });
    `,
    "hide-chrome-runtime": `
      try { delete window.chrome.runtime; } catch (e) {}
    `,
    "match-real-deviceMemory": `
      try { Object.defineProperty(navigator, "deviceMemory", { get: () => 32, configurable: true }); } catch (e) {}
    `,
    "match-real-hardwareConcurrency": `
      try { Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 18, configurable: true }); } catch (e) {}
    `,
    "wipe-navigator-prototype-extras": `
      // Remove any navigator prototype keys not in real Chrome 147 headed.
      const real = new Set(["adAuctionComponents","appCodeName","appName","appVersion","bluetooth","canLoadAdAuctionFencedFrame","canShare","clearAppBadge","clearOriginJoinedAdInterestGroups","clipboard","connection","constructor","cookieEnabled","createAuctionNonce","credentials","deprecatedReplaceInURN","deprecatedRunAdAuctionEnforcesKAnonymity","deprecatedURNToURL","deviceMemory","devicePosture","doNotTrack","geolocation","getBattery","getGamepads","getInstalledRelatedApps","getInterestGroupAdAuctionData","getUserMedia","gpu","hardwareConcurrency","hid","ink","javaEnabled","joinAdInterestGroup","keyboard","language","languages","leaveAdInterestGroup","locks","login","managed","maxTouchPoints","mediaCapabilities","mediaDevices","mediaSession","mimeTypes","onLine","pdfViewerEnabled","permissions","platform","plugins","presentation","product","productSub","protectedAudience","registerProtocolHandler","requestMIDIAccess","requestMediaKeySystemAccess","runAdAuction","scheduling","sendBeacon","serial","serviceWorker","setAppBadge","share","storage","storageBuckets","unregisterProtocolHandler","updateAdInterestGroups","usb","userActivation","userAgent","userAgentData","vendor","vendorSub","vibrate","virtualKeyboard","wakeLock","webdriver","webkitGetUserMedia","webkitPersistentStorage","webkitTemporaryStorage","windowControlsOverlay","xr"]);
      const proto = Object.getPrototypeOf(navigator);
      for (const k of Object.getOwnPropertyNames(proto)) {
        if (!real.has(k)) {
          try { delete proto[k]; } catch (e) {}
        }
      }
    `,
  };
  if (simpleScripts[mode]) {
    return `<script>(function(){try{${simpleScripts[mode]}}catch(e){}})();</script>`;
  }
  return `<script>
(function(){
  try {
    const OPS = ${opJson};
    const opSet = new Set(OPS);
    const isDd = ${isDdCanvas};
    // Wrap getContext via defineProperty with the ORIGINAL underlying
    // function stored in a WeakMap keyed on the proto, so .toString() etc
    // still show the native [native code] signature. The getContext slot
    // receives a data property that uses Object.defineProperty to hide the
    // tampering from naive prototype walkers.
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, attrs) {
      const ctx = origGetContext.call(this, type, attrs);
      if (!isDd(this) || !ctx || String(type).toLowerCase() !== "2d") return ctx;
      const methodNames = ["fill","fillRect","stroke","strokeRect","fillText","strokeText","drawImage","putImageData","arc","bezierCurveTo","quadraticCurveTo","lineTo","moveTo","rect","ellipse","closePath","beginPath","clip"];
      const ablator = new Proxy(ctx, {
        get(t, prop, recv) {
          if (prop === "fillStyle" && opSet.has("__fillStyleObj")) return "rgba(0,0,0,0)";
          if (prop === "shadowBlur" && opSet.has("__shadow")) return 0;
          if (prop === "shadowColor" && opSet.has("__shadow")) return "rgba(0,0,0,0)";
          const v = t[prop];
          if (typeof v === "function" && methodNames.includes(String(prop)) && opSet.has(String(prop))) {
            return function() { /* ablated */ };
          }
          if (typeof v === "function" && String(prop) === "getImageData" && opSet.has("__getImageData")) {
            return function(x, y, w, h) {
              const res = v.call(t, x, y, w, h);
              try { for (let i = 0; i < res.data.length; i++) res.data[i] = (i * 7 + 11) & 0xff; } catch (e) {}
              return res;
            };
          }
          if (typeof v === "function") return v.bind(t);
          return v;
        },
        set(t, prop, val) {
          if (prop === "fillStyle" && opSet.has("__fillStyleObj") && val && typeof val === "object") {
            t.fillStyle = "rgba(0,0,0,0)";
            return true;
          }
          if (opSet.has("__shadow") && (prop === "shadowBlur" || prop === "shadowColor" || prop === "shadowOffsetX" || prop === "shadowOffsetY")) {
            return true;  // silently drop
          }
          t[prop] = val;
          return true;
        },
      });
      return ablator;
    };
  } catch (e) {}
})();
</script>`;
}

async function runOnce(mode: AblateMode): Promise<string[]> {
  const jar = new CookieJar();
  const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30_000 });
  const html = await initial.response.text();
  const config = extractDataDomeConfig(html);
  if (!config) return [];

  const ddCookie = jar.getCookies().find((c) => c.name === "datadome")?.value || config.cookie || "";
  const url =
    `https://${config.host}/interstitial/` +
    `?initialCid=${encodeURIComponent(config.cid)}` +
    `&hash=${encodeURIComponent(config.hsh)}` +
    `&cid=${encodeURIComponent(ddCookie)}` +
    `&referer=${encodeURIComponent(target)}` +
    `&s=${config.s ?? ""}` +
    (config.e ? `&e=${config.e}` : "") +
    `&b=${config.b ?? ""}` +
    `&dm=cd`;

  const resp = await fetchSubResource(url, target, "xhr", profile, jar);
  const interHtml = await resp.text();

  const originalUrl = target;
  const originalOrigin = new URL(target).origin;
  const parentShim = `<script>
(function(){
  var fakeL={assign:function(u){try{window.location.replace(String(u));}catch(e){}},replace:function(u){try{window.location.replace(String(u));}catch(e){}}};
  try{Object.defineProperty(fakeL,"href",{get:function(){return ${JSON.stringify(originalUrl)};},set:function(u){try{window.location.replace(String(u));}catch(e){}}});Object.defineProperty(fakeL,"origin",{get:function(){return ${JSON.stringify(originalOrigin)};}});}catch(e){}
  var fakeP={postMessage:function(){},location:fakeL};
  try{Object.defineProperty(window,"parent",{get:function(){return fakeP;},configurable:true});}catch(e){}
  try{Object.defineProperty(window,"top",{get:function(){return fakeP;},configurable:true});}catch(e){}
})();
</script>`;

  const ablate = ablationShim(mode);
  const shimmed = interHtml.replace("</head>", ablate + parentShim + "</head>");

  resetXhrDebugLog();
  const runtime = new PageRuntime();
  await runtime.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });

  let latestPost: any = null;
  for (let i = 0; i < 4; i++) {
    await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
    await new Promise((r) => setTimeout(r, 300));
    const posts = getXhrDebugLog().filter((e) => e.method === "POST" && e.url.includes("/interstitial/"));
    if (posts.length > 0) latestPost = posts[posts.length - 1];
  }
  await runtime.close();

  if (!latestPost) return [];
  let parsed: any = null;
  try { parsed = JSON.parse(latestPost.responseBody ?? "null"); } catch { parsed = null; }
  const captchaUrl = String(parsed?.url ?? "");
  const irMatch = captchaUrl.match(/&ir=([^&]+)/);
  const irList = irMatch ? decodeURIComponent(irMatch[1]).split(",").sort() : [];
  return irList;
}

const modes: AblateMode[] = [
  "none",
  "delete-webdriver",
  "restore-native-toString",
  "hide-chrome-runtime",
  "match-real-deviceMemory",
  "match-real-hardwareConcurrency",
  "wipe-navigator-prototype-extras",
];
const results: Record<AblateMode, string[]> = {} as any;

for (const mode of modes) {
  console.log(`\n[bisect] running mode=${mode}...`);
  const ir = await runOnce(mode);
  results[mode] = ir;
  console.log(`[bisect] mode=${mode} ir=[${ir.join(",")}] count=${ir.length}`);
}

console.log("\n========== IR→PRIMITIVE MAP ==========");
const baseline = new Set(results.none);
for (const mode of modes) {
  if (mode === "none") continue;
  const after = new Set(results[mode]);
  const removed = [...baseline].filter((c) => !after.has(c));
  const added = [...after].filter((c) => !baseline.has(c));
  console.log(`${mode}: removed=[${removed.join(",")}] added=[${added.join(",")}]`);
}

console.log("\n========== RAW ==========");
for (const mode of modes) {
  console.log(`${mode}: ${results[mode].join(",")}`);
}

process.exit(0);
