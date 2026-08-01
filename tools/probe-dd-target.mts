import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><head><title>probe</title></head><body></body></html>`,
  url: "https://www.yelp.com/sf",
  profile,
  cookieJar: jar,
  timeout: 10000,
  responseHeaders: { "content-type": "text/html" },
});

const probe = await runtime.render({
  scriptTimeout: 5000,
  evaluation: {
    expression: `
      // Can we see the Request and create it ourselves without DD interference?
      var out = {};
      out.RequestType = typeof Request;
      out.RequestName = Request.name;
      out.RequestStr = String(Request);
      out.ReqEqWin = Request === window.Request;
      out.docBase = document.baseURI;
      out.locHref = location.href;
      try {
        var r = new Request("/");
        out.ok = r.url;
      } catch (e) { out.err = String(e.message); out.stk = String(e.stack).split("\\n").slice(0,5).join("|"); }
      return JSON.stringify(out);
    `,
    timeout: 3000,
  },
});
console.log(probe.evaluationResult);
await runtime.close();
process.exit(0);
