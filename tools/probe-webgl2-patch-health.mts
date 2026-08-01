/**
 * Debug: confirm whether our patches are actually installed on the
 * canvas prototype at evaluation time. If getContext / getParameter
 * are native (not our overrides), we know the facade pipeline isn't
 * reaching renderPage's JS world.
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
      const c = document.createElement("canvas");
      const proto = HTMLCanvasElement.prototype;
      const getCtxStr = proto.getContext.toString();
      const ctx = c.getContext("webgl2");
      const gpStr = ctx ? ctx.getParameter.toString() : "(no ctx)";
      return {
        // The original native getContext toString begins with
        // "function getContext() { [native code] }". Our overrides
        // look like user functions. We check the length + a hash of
        // each so we can see at a glance which wrapper is active.
        protoGetContext: {
          length: getCtxStr.length,
          native: /\\[native code\\]/.test(getCtxStr),
          head: getCtxStr.slice(0, 120),
        },
        ctxGetParameter: {
          length: gpStr.length,
          native: /\\[native code\\]/.test(gpStr),
          head: gpStr.slice(0, 160),
        },
        // Hint from our override: web-apis.ts uses "nativeFunction" tag
        // and sets the name.
        ctxCtorName: ctx?.constructor?.name,
        hasStubMarker: (function () {
          // canvas.ts's createWebGLStub creates an object where
          // ctx.canvas points back to the canvas element. If that link
          // is present + matches, the stub is the active context.
          try { return ctx?.canvas === c; } catch (e) { return "ERR: " + e.message; }
        })(),
        // Direct param checks: if we're hitting ONE of our two overrides,
        // we'd get 1024 for MAX_FRAGMENT_UNIFORM_VECTORS. 896 means
        // neither override fired.
        MAX_FRAGMENT_UNIFORM_VECTORS: ctx?.getParameter(ctx.MAX_FRAGMENT_UNIFORM_VECTORS),
        // 0x1F02 is VERSION; if our override fired for webgl2 we'd see
        // "WebGL 2.0 (OpenGL ES 3.0 Chromium)". "WebGL 1.0" ⇒ override
        // is treating every context as WebGL1.
        VERSION: ctx?.getParameter(0x1F02),
      };
    `,
    timeout: 10_000,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
