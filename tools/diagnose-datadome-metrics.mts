import { CookieJar } from "../src/browser/cookies.js";
import { fetchSubResource, engineFetch } from "../src/browser/fetch.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { renderPage } from "../src/renderer/engine.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";

const targetUrl = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);
const cookieJar = new CookieJar();

const initial = await engineFetch(targetUrl, {
  profile,
  cookieJar,
  destination: "document",
  timeout: 30000,
});
const challengeHtml = await initial.response.text();
const config = extractDataDomeConfig(challengeHtml);
if (!config?.host || !config.cid || !config.hsh) {
  throw new Error("Unable to extract DataDome config");
}

const ddCookie = config.cookie || cookieJar.getCookies().find((candidate) => candidate.name === "datadome")?.value || "";
const interstitialUrl =
  `https://${config.host}/interstitial/` +
  `?initialCid=${encodeURIComponent(config.cid)}` +
  `&hash=${encodeURIComponent(config.hsh)}` +
  `&cid=${encodeURIComponent(ddCookie)}` +
  `&referer=${encodeURIComponent(targetUrl)}` +
  `&s=${config.s ?? ""}` +
  (config.e ? `&e=${config.e}` : "") +
  `&b=${config.b ?? ""}` +
  `&dm=cd`;

const interstitialResponse = await fetchSubResource(interstitialUrl, targetUrl, "xhr", profile, cookieJar);
let interstitialHtml = await interstitialResponse.text();

const metricHook = `
<script>
(function () {
  function persist(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {}
  }
  window.__ddMetrics = [];
  window.__dd872 = null;
  window.__ddPayload = null;
  window.__ddErrors = [];
  window.addEventListener("error", function (event) {
    window.__ddErrors.push({
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    });
    persist("__ddErrors", window.__ddErrors);
  });
  window.addEventListener("unhandledrejection", function (event) {
    window.__ddErrors.push({
      rejection: String(event.reason && event.reason.stack || event.reason),
    });
    persist("__ddErrors", window.__ddErrors);
  });
})();
</script>`;

interstitialHtml = interstitialHtml.replace("<head>", `<head>${metricHook}`);
interstitialHtml = interstitialHtml.replace(
  "var w=(a=I())[2];Q=w[0],o=w[2];",
  `var w=(a=I())[2];Q=w[0],o=w[2];
  var __steerOrigMetricPush = Q;
  Q = function(k, v) {
    try {
      window.__ddMetrics.push([k, v]);
      localStorage.setItem("__ddMetrics", JSON.stringify(window.__ddMetrics));
    } catch (error) {}
    return __steerOrigMetricPush.apply(this, arguments);
  };`,
);
interstitialHtml = interstitialHtml.replace(
  "var i=B(872)();",
  `var i=B(872)();
  try {
    window.__dd872 = {
      i: i && i.i,
      u: i && i.u,
      e: i && i.e ? String(i.e).slice(0, 500) : null,
      r: i && i.r ? String(i.r).slice(0, 5000) : null
    };
    localStorage.setItem("__dd872", JSON.stringify(window.__dd872));
  } catch (error) {}`,
);
interstitialHtml = interstitialHtml.replace(
  "D={plv2:o(window.ddm.cid),plv3:C}}",
  `D={plv2:o(window.ddm.cid),plv3:C};
  try {
    window.__ddPayload = {
      plv2: D.plv2,
      plv3: D.plv3 ? String(D.plv3).slice(0, 5000) : null
    };
    localStorage.setItem("__ddPayload", JSON.stringify(window.__ddPayload));
  } catch (error) {}}`,
);
interstitialHtml = interstitialHtml.replace(
  "</head>",
  `<script>
  (function () {
    var fakeParent = {
      postMessage: function (data) {
        try {
          var parsed = typeof data === "string" ? JSON.parse(data) : data;
          if (parsed && parsed.cookie) {
            document.cookie = parsed.cookie;
          }
        } catch (error) {}
      },
      location: {
        href: ${JSON.stringify(targetUrl)},
        origin: ${JSON.stringify(new URL(targetUrl).origin)}
      }
    };
    try {
      Object.defineProperty(window, "parent", { get: function () { return fakeParent; }, configurable: true });
      Object.defineProperty(window, "top", { get: function () { return fakeParent; }, configurable: true });
    } catch (error) {}
  })();
  </script></head>`,
);

const rendered = await renderPage({
  html: interstitialHtml,
  url: interstitialUrl,
  profile,
  cookieJar,
  timeout: 45000,
  scriptTimeout: 15000,
  captureNetwork: true,
  evaluation: {
    expression: `
      return {
        href: location.href,
        metrics: JSON.parse(localStorage.getItem("__ddMetrics") || "[]"),
        dd872: JSON.parse(localStorage.getItem("__dd872") || "null"),
        payload: JSON.parse(localStorage.getItem("__ddPayload") || "null"),
        errors: JSON.parse(localStorage.getItem("__ddErrors") || "[]")
      };
    `,
    timeout: 2000,
  },
});

const result = rendered.evaluationResult as {
  href?: string;
  metrics?: Array<[string, unknown]>;
  dd872?: { i?: unknown; u?: unknown; e?: string | null; r?: string | null } | null;
  payload?: { plv2?: string | null; plv3?: string | null } | null;
  errors?: Array<Record<string, unknown>>;
};

const interestingMetricKeys = new Set([
  "SxfObl",
  "7AhfRP",
  "qYOAqr",
  "gwjxiq",
  "VSz066",
  "FHXJ0m",
  "om5pbB",
  "vpFl2n",
  "Io0lNe",
  "UYATHv",
  "nUpZV4",
  "jhFDn3",
  "gsJKJb",
]);

console.log(JSON.stringify({
  href: result?.href ?? null,
  dd872: result?.dd872 ?? null,
  payload: result?.payload ?? null,
  errors: result?.errors ?? [],
  interestingMetrics: (result?.metrics ?? []).filter(([key]) => interestingMetricKeys.has(String(key))),
  metricCount: result?.metrics?.length ?? 0,
  networkEntries: (rendered.networkLog?.entries ?? [])
    .filter((entry) => entry.url.includes("captcha-delivery"))
    .map((entry) => ({
      method: entry.method,
      status: entry.status,
      resourceType: entry.resourceType,
      url: entry.url,
      responseBody: entry.responseBody?.slice(0, 500) ?? null,
    })),
}, null, 2));
