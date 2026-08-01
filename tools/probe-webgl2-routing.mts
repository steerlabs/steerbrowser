/**
 * Debug: check which WebGL context our stack returns for
 * getContext("webgl") vs getContext("webgl2"). If they both
 * report the same VERSION string, getContext("webgl2") is falling
 * back to the WebGL1 stub.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const html = "<!doctype html><html><head></head><body></body></html>";
const result = await renderPage({
  html,
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      function inspect(kind) {
        const c = document.createElement("canvas");
        const ctx = c.getContext(kind);
        if (!ctx) return { kind, got: null };
        return {
          kind,
          ctorName: ctx.constructor?.name,
          instanceOfWebGL1: typeof WebGLRenderingContext !== "undefined" && ctx instanceof WebGLRenderingContext,
          instanceOfWebGL2: typeof WebGL2RenderingContext !== "undefined" && ctx instanceof WebGL2RenderingContext,
          VERSION: (function () { try { return ctx.getParameter(ctx.VERSION); } catch (e) { return "ERR: " + e.message; } })(),
          SHADING_LANGUAGE_VERSION: (function () { try { return ctx.getParameter(ctx.SHADING_LANGUAGE_VERSION); } catch (e) { return "ERR: " + e.message; } })(),
          MAX_FRAGMENT_UNIFORM_VECTORS: (function () { try { return ctx.getParameter(ctx.MAX_FRAGMENT_UNIFORM_VECTORS); } catch (e) { return "ERR"; } })(),
          MAX_VARYING_VECTORS: (function () { try { return ctx.getParameter(ctx.MAX_VARYING_VECTORS); } catch (e) { return "ERR"; } })(),
          extensionsFirst5: (function () { try { return (ctx.getSupportedExtensions() || []).slice(0, 5); } catch (e) { return "ERR"; } })(),
        };
      }
      return {
        webgl: inspect("webgl"),
        webgl2: inspect("webgl2"),
      };
    `,
    timeout: 10_000,
  },
});

console.log("evaluationResult:", JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
