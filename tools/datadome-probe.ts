import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch, fetchSubResource } from "../src/browser/fetch.js";
import {
  extractDataDomeConfig,
  isDataDomeChallenge,
} from "../src/browser/datadome.js";
import {
  getNativeCanvasDebugLog,
  resetNativeCanvasDebugLog,
} from "../src/fingerprint/native-canvas2d.js";
import {
  getOffscreenCanvasDebugLog,
  resetOffscreenCanvasDebugLog,
} from "../src/fingerprint/web-apis.js";
import { getNativeRenderOps } from "../src/fingerprint/native-render.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import {
  PageRuntime,
  getWorkerDebugLog,
  renderPage,
  resetWorkerDebugLog,
} from "../src/renderer/engine.js";

const DEFAULT_URL =
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

interface DataDomeApiResult {
  view?: string;
  xddb?: string;
  cookie?: string;
}

function getDataDomeCookieValue(cookieJar: CookieJar, url: string): string | null {
  const domain = new URL(url).hostname.replace(/^www\./, "");
  const cookie = cookieJar.getCookies().find((candidate) =>
    candidate.name === "datadome" &&
    domain.includes(candidate.domain.replace(/^\./, ""))
  );
  return cookie?.value ?? null;
}

function buildParentShim(originalUrl: string): string {
  return `<script>
(function(){
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        if (parsed && parsed.cookie) {
          document.cookie = parsed.cookie;
        }
      } catch (err) {}
    },
    location: {
      href: ${JSON.stringify(originalUrl)},
      origin: ${JSON.stringify(new URL(originalUrl).origin)}
    }
  };
  try {
    Object.defineProperty(window, "parent", { get: function() { return fakeParent; }, configurable: true });
    Object.defineProperty(window, "top", { get: function() { return fakeParent; }, configurable: true });
  } catch (err) {}
})();
</script>`;
}

function buildProbeShim(): string {
  return `<script>
(function() {
  var limit = function(value, max) {
    var text = "";
    try {
      text = typeof value === "string" ? value : JSON.stringify(value);
    } catch (err) {
      text = String(value);
    }
    return text.length > max ? text.slice(0, max) + "..." : text;
  };
  var probe = window.__ddProbe = {
    errors: [],
    rejections: [],
    fetches: [],
    xhrs: [],
    beacons: [],
    workers: [],
    consoleErrors: [],
    canvases: [],
    canvasOps: []
  };

  var push = function(bucket, entry) {
    try {
      probe[bucket].push(entry);
      if (window.localStorage) {
        window.localStorage.setItem("__ddProbe", JSON.stringify(probe));
      }
    } catch (err) {}
  };

  try {
    if (window.localStorage) {
      window.localStorage.setItem("__ddProbe", JSON.stringify(probe));
    }
  } catch (err) {}

  window.addEventListener("error", function(event) {
    push("errors", {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno
    });
  });

  window.addEventListener("unhandledrejection", function(event) {
    push("rejections", {
      reason: limit(event.reason, 400)
    });
  });

  if (window.console && typeof window.console.error === "function") {
    var originalConsoleError = window.console.error.bind(window.console);
    window.console.error = function() {
      push("consoleErrors", {
        args: Array.prototype.slice.call(arguments).map(function(arg) {
          return limit(arg, 300);
        })
      });
      return originalConsoleError.apply(this, arguments);
    };
  }

  if (typeof window.fetch === "function") {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      var url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
      push("fetches", {
        phase: "start",
        url: url,
        method: init && init.method ? String(init.method).toUpperCase() : "GET"
      });
      return originalFetch(input, init).then(function(response) {
        push("fetches", {
          phase: "end",
          url: url,
          status: response.status,
          type: response.type
        });
        return response;
      }).catch(function(error) {
        push("fetches", {
          phase: "error",
          url: url,
          error: String(error && error.message ? error.message : error)
        });
        throw error;
      });
    };
  }

  if (typeof window.XMLHttpRequest === "function") {
    var NativeXHR = window.XMLHttpRequest;
    window.XMLHttpRequest = function() {
      var xhr = new NativeXHR();
      var open = xhr.open;
      var send = xhr.send;
      var info = { method: "GET", url: "" };
      xhr.open = function(method, url) {
        info.method = String(method || "GET").toUpperCase();
        info.url = String(url || "");
        return open.apply(this, arguments);
      };
      xhr.addEventListener("loadend", function() {
        push("xhrs", {
          method: info.method,
          url: info.url,
          status: xhr.status,
          responseText: typeof xhr.responseText === "string" ? xhr.responseText.slice(0, 300) : null
        });
      });
      xhr.send = function(body) {
        push("xhrs", {
          phase: "start",
          method: info.method,
          url: info.url,
          body: body && typeof body === "string" ? body.slice(0, 300) : null
        });
        return send.apply(this, arguments);
      };
      return xhr;
    };
    window.XMLHttpRequest.prototype = NativeXHR.prototype;
  }

  if (window.navigator && typeof window.navigator.sendBeacon === "function") {
    var originalSendBeacon = window.navigator.sendBeacon.bind(window.navigator);
    window.navigator.sendBeacon = function(url, data) {
      push("beacons", {
        url: String(url || ""),
        data: data && typeof data === "string" ? data.slice(0, 300) : String(data)
      });
      return originalSendBeacon(url, data);
    };
  }

  if (typeof window.Worker === "function") {
    var NativeWorker = window.Worker;
    var WrappedWorker = function(resource, options) {
      var worker = new NativeWorker(resource, options);
      var record = {
        resource: String(resource || ""),
        errors: [],
        messages: []
      };
      push("workers", record);
      try {
        worker.addEventListener("error", function(event) {
          record.errors.push({
            message: event.message,
            filename: event.filename,
            lineno: event.lineno,
            colno: event.colno
          });
        });
        worker.addEventListener("message", function(event) {
          record.messages.push({
            data: limit(event.data, 300)
          });
        });
      } catch (err) {}
      return worker;
    };
    WrappedWorker.prototype = NativeWorker.prototype;
    Object.setPrototypeOf(WrappedWorker, NativeWorker);
    window.Worker = WrappedWorker;
  }

  var wrapContext = function(kind, ctx) {
    if (!ctx || ctx.__ddProbeWrapped) return ctx;
    try {
      Object.defineProperty(ctx, "__ddProbeWrapped", {
        value: true,
        configurable: true
      });
    } catch (err) {}
    var methods = kind === "2d"
      ? ["fillText", "strokeText", "measureText", "fillRect", "getImageData", "putImageData", "drawImage"]
      : ["readPixels", "getParameter", "getExtension", "shaderSource", "compileShader", "drawArrays", "drawElements"];
    methods.forEach(function(name) {
      if (typeof ctx[name] !== "function") return;
      var original = ctx[name].bind(ctx);
      ctx[name] = function() {
        push("canvasOps", {
          kind: kind,
          method: name,
          args: Array.prototype.slice.call(arguments, 0, 4).map(function(arg) {
            return limit(arg, 200);
          })
        });
        return original.apply(this, arguments);
      };
    });
    return ctx;
  };

  var wrapCanvasClass = function(name, ctor) {
    if (!ctor || !ctor.prototype || typeof ctor.prototype.getContext !== "function") return;
    var originalGetContext = ctor.prototype.getContext;
    ctor.prototype.getContext = function(type) {
      var ctx = originalGetContext.apply(this, arguments);
      var kind = String(type || "").toLowerCase();
      push("canvases", {
        canvasClass: name,
        type: kind,
        native2d: !!(ctx && ctx.__steerNativeCanvas2D),
        hasReadPixels: !!(ctx && typeof ctx.readPixels === "function"),
        hasMeasureText: !!(ctx && typeof ctx.measureText === "function")
      });
      if (kind === "2d" || kind === "webgl" || kind === "experimental-webgl" || kind === "webgl2") {
        wrapContext(kind === "2d" ? "2d" : "webgl", ctx);
      }
      return ctx;
    };
    if (typeof ctor.prototype.toDataURL === "function") {
      var originalToDataURL = ctor.prototype.toDataURL;
      ctor.prototype.toDataURL = function() {
        push("canvasOps", {
          kind: "canvas",
          method: "toDataURL",
          args: Array.prototype.slice.call(arguments, 0, 2).map(function(arg) {
            return limit(arg, 120);
          })
        });
        return originalToDataURL.apply(this, arguments);
      };
    }
  };

  wrapCanvasClass("HTMLCanvasElement", window.HTMLCanvasElement);
  wrapCanvasClass("OffscreenCanvas", window.OffscreenCanvas);
})();
</script>`;
}

function extractDataDomeApiResult(responseBody: string | null): DataDomeApiResult | null {
  if (!responseBody) return null;

  try {
    const parsed = JSON.parse(responseBody) as DataDomeApiResult;
    if (parsed.view || parsed.xddb || parsed.cookie) {
      return parsed;
    }
  } catch {
    // Fall through to regex extraction for JSON-like fragments.
  }

  const view = responseBody.match(/"view"\s*:\s*"([^"]+)"/)?.[1];
  const xddb = responseBody.match(/"xddb"\s*:\s*"([^"]+)"/)?.[1];
  const cookie = responseBody.match(/"cookie"\s*:\s*"([^"]+)"/)?.[1];
  if (!view && !xddb && !cookie) return null;

  return { view, xddb, cookie };
}

function summarizeInterestingEntries(entries: Array<{
  method: string;
  url: string;
  status: number;
  mimeType: string;
  resourceType: string;
  responseBody: string | null;
}>) {
  return entries
    .filter((entry) =>
      entry.url.includes("captcha-delivery.com") ||
      entry.url.includes("/interstitial/")
    )
    .map((entry) => ({
      method: entry.method,
      status: entry.status,
      resourceType: entry.resourceType,
      mimeType: entry.mimeType,
      url: entry.url,
      api: extractDataDomeApiResult(entry.responseBody),
      responsePreview: entry.responseBody
        ? entry.responseBody.slice(0, 300)
        : null,
    }));
}

async function main() {
  const targetUrl = process.argv[2] ?? DEFAULT_URL;
  const seed = Number.parseInt(process.argv[3] ?? "42", 10);
  const profile = selectProfile(Number.isFinite(seed) ? seed : 42);
  const cookieJar = new CookieJar();

  console.log(JSON.stringify({
    phase: "start",
    targetUrl,
    seed: Number.isFinite(seed) ? seed : 42,
  }, null, 2));

  const initial = await engineFetch(targetUrl, {
    profile,
    cookieJar,
    destination: "document",
    redirect: "manual",
    userActivation: true,
    timeout: 30000,
  });
  const initialHtml = await initial.response.text();

  console.log(JSON.stringify({
    phase: "initial-fetch",
    status: initial.response.status,
    finalUrl: initial.finalUrl,
    bodyBytes: initialHtml.length,
    hasDataDomeChallenge: isDataDomeChallenge(initialHtml),
    dataDomeCookie: getDataDomeCookieValue(cookieJar, targetUrl),
  }, null, 2));

  if (!isDataDomeChallenge(initialHtml)) {
    return;
  }

  const bootstrapResult = await renderPage({
    html: initialHtml,
    url: initial.finalUrl,
    profile,
    cookieJar,
    timeout: 20000,
    scriptTimeout: 15000,
    captureNetwork: true,
    skipExtraction: true,
  });

  console.log(JSON.stringify({
    phase: "bootstrap-render",
    dataDomeCookie: getDataDomeCookieValue(cookieJar, targetUrl),
    interestingNetwork: summarizeInterestingEntries(
      bootstrapResult.networkLog?.entries ?? [],
    ),
  }, null, 2));

  const config = extractDataDomeConfig(initialHtml);
  if (!config?.host || !config.cid || !config.hsh) {
    console.log(JSON.stringify({
      phase: "config",
      error: "Unable to extract DataDome config",
    }, null, 2));
    return;
  }

  const ddCookie = config.cookie || getDataDomeCookieValue(cookieJar, targetUrl) || "";
  const interstitialUrl =
    `https://${config.host}/interstitial/` +
    `?initialCid=${encodeURIComponent(config.cid)}` +
    `&hash=${encodeURIComponent(config.hsh)}` +
    `&cid=${encodeURIComponent(ddCookie)}` +
    `&referer=${encodeURIComponent(initial.finalUrl)}` +
    `&s=${config.s ?? ""}` +
    (config.e ? `&e=${config.e}` : "") +
    `&b=${config.b ?? ""}` +
    `&dm=cd`;

  const interstitialResponse = await fetchSubResource(
    interstitialUrl,
    initial.finalUrl,
    "xhr",
    profile,
    cookieJar,
  );
  const interstitialHtml = await interstitialResponse.text();

  console.log(JSON.stringify({
    phase: "interstitial-fetch",
    status: interstitialResponse.status,
    bodyBytes: interstitialHtml.length,
    interstitialUrl,
    dataDomeCookie: getDataDomeCookieValue(cookieJar, targetUrl),
  }, null, 2));

  const shimMarkup = `${buildProbeShim()}${buildParentShim(initial.finalUrl)}`;
  const shimmedHtml = interstitialHtml.includes("<head>")
    ? interstitialHtml.replace("<head>", `<head>${shimMarkup}`)
    : `${shimMarkup}${interstitialHtml}`;
  resetNativeCanvasDebugLog();
  resetOffscreenCanvasDebugLog();
  resetWorkerDebugLog();
  const nativeOps = getNativeRenderOps() as any;
  try {
    nativeOps?.op_canvas_debug_reset?.();
  } catch {}

  const runtime = new PageRuntime();
  let interstitialResult: Awaited<ReturnType<typeof renderPage>> | null = null;
  const collectedNetworkEntries: Array<{
    method: string;
    url: string;
    status: number;
    mimeType: string;
    resourceType: string;
    responseBody: string | null;
  }> = [];

  try {
    await runtime.load({
      html: shimmedHtml,
      url: interstitialUrl,
      profile,
      cookieJar,
      timeout: 35000,
      captureNetwork: true,
    });

    for (let cycle = 0; cycle < 4; cycle++) {
      interstitialResult = await runtime.render({
        scriptTimeout: 8000,
        captureNetwork: true,
        skipExtraction: true,
        evaluation: {
          expression: "return JSON.stringify(window.__ddProbe ?? null)",
          timeout: 1000,
        },
      });
      collectedNetworkEntries.push(...(interstitialResult.networkLog?.entries ?? []));
      const api = summarizeInterestingEntries(collectedNetworkEntries)
        .map((entry) => entry.api)
        .find((entry) => entry?.view || entry?.xddb || entry?.cookie);
      if (api) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await runtime.close();
  }

  const interestingNetwork = summarizeInterestingEntries(collectedNetworkEntries);
  const apiResult =
    interestingNetwork
      .map((entry) => entry.api)
      .find((entry) => entry?.view || entry?.xddb || entry?.cookie) ?? null;
  const probe =
    typeof interstitialResult?.evaluationResult === "string"
      ? JSON.parse(interstitialResult.evaluationResult)
      : interstitialResult?.evaluationResult ?? null;

  console.log(JSON.stringify({
    phase: "interstitial-render",
    dataDomeCookie: getDataDomeCookieValue(cookieJar, targetUrl),
    apiResult,
    probe,
    workerDebug: getWorkerDebugLog(),
    offscreenCanvasDebug: getOffscreenCanvasDebugLog(),
    nativeCanvasDebug: getNativeCanvasDebugLog(),
    nativeAddonCanvasDebug: (() => {
      try {
        const payload = nativeOps?.op_canvas_debug_snapshot_json?.();
        return typeof payload === "string" ? JSON.parse(payload) : payload ?? null;
      } catch {
        return null;
      }
    })(),
    interestingNetwork,
  }, null, 2));

  const final = await engineFetch(targetUrl, {
    profile,
    cookieJar,
    destination: "document",
    redirect: "manual",
    userActivation: true,
    timeout: 30000,
  });
  const finalHtml = await final.response.text();

  console.log(JSON.stringify({
    phase: "final-fetch",
    status: final.response.status,
    finalUrl: final.finalUrl,
    bodyBytes: finalHtml.length,
    hasDataDomeChallenge: isDataDomeChallenge(finalHtml),
    dataDomeCookie: getDataDomeCookieValue(cookieJar, targetUrl),
  }, null, 2));
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(JSON.stringify({ phase: "error", message }, null, 2));
  process.exitCode = 1;
});
