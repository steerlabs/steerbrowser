/**
 * plv2's plaintext worker code (captured via TextEncoder hook at
 * inLen=5427) reads navigator.{ua, hc, pf, mob, lgs, onL} AND does
 * WebGL via OffscreenCanvas INSIDE A WEB WORKER. If our Worker's
 * navigator.userAgentData is missing/different, t.mob becomes "NA"
 * while real Chrome gets `false` — a stack-specific tell that would
 * manifest as one of the always-on IR codes.
 *
 * Probe what our Worker actually exposes vs what plv2 expects.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const result = await renderPage({
  html: "<!doctype html><html><head></head><body></body></html>",
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return new Promise((resolve, reject) => {
        try {
          if (typeof Worker === "undefined") {
            return resolve({ error: "Worker undefined" });
          }
          const workerSrc = \`
            const t = {};
            try {
              t.ua_type = typeof navigator.userAgent;
              t.ua = String(navigator.userAgent).slice(0, 200);
              t.hc = navigator.hardwareConcurrency;
              t.pf = navigator.platform;
              t.uad_type = typeof navigator.userAgentData;
              t.uad_mobile = navigator.userAgentData ? navigator.userAgentData.mobile : "NA";
              t.uad_brands = navigator.userAgentData ? JSON.stringify(navigator.userAgentData.brands) : "NA";
              t.uad_platform = navigator.userAgentData ? navigator.userAgentData.platform : "NA";
              t.lgs = JSON.stringify(navigator.languages);
              t.onL = navigator.onLine;
              t.hasOffscreenCanvas = typeof OffscreenCanvas;
              t.hasCrypto = typeof crypto;
              t.hasCryptoSubtle = typeof (crypto && crypto.subtle);
              t.hasPerformanceNow = typeof (performance && performance.now);
              try {
                const oc = new OffscreenCanvas(1, 1);
                const gl = oc.getContext("webgl");
                t.oc_webgl = typeof gl;
                if (gl) {
                  t.gl_version = gl.getParameter(gl.VERSION);
                  const ext = gl.getExtension("WEBGL_debug_renderer_info");
                  t.ext_type = typeof ext;
                  if (ext) {
                    t.glvd = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
                    t.glrd = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
                  }
                }
              } catch (e) { t.oc_err = String(e); }
              try {
                const oc = new OffscreenCanvas(10, 10);
                const ctx = oc.getContext("2d");
                t.oc2d_type = typeof ctx;
              } catch (e) { t.oc2d_err = String(e); }
            } catch (e) {
              t.err = String(e);
            }
            self.postMessage(t);
          \`;
          const blob = new Blob([workerSrc], { type: "application/javascript" });
          const url = URL.createObjectURL(blob);
          const worker = new Worker(url);
          worker.onmessage = (ev) => { URL.revokeObjectURL(url); worker.terminate(); resolve(ev.data); };
          worker.onerror = (err) => { URL.revokeObjectURL(url); worker.terminate(); resolve({ onerror: String(err?.message || err) }); };
          setTimeout(() => { try { worker.terminate(); } catch {} resolve({ timeout: true }); }, 8000);
        } catch (e) { resolve({ outer_err: String(e) }); }
      });
    `,
    timeout: 15_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
