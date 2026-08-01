/**
 * Hook String.fromCharCode.apply, atob, btoa, and key conversion paths to
 * trace what happens when challenge.js builds the solution buffer.
 *
 * The smoking gun is solution_data = base64("[object ArrayBuffer]"). We want
 * to know WHERE that "[object ArrayBuffer]" string came from.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch } from "../src/browser/fetch.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const first = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const html1 = await first.response.text();

const tracedHtml = html1.replace(
  /<script type="text\/javascript" src="https:\/\/www\.booking\.com\/__challenge_/,
  `<script>
(function(){
  // Trace storage that lives in window so we can read it after render.
  globalThis.__steerAwsWafTrace = [];
  const trace = globalThis.__steerAwsWafTrace;

  // Hook String.fromCharCode.apply
  const origApply = Function.prototype.apply;
  const origFromCharCode = String.fromCharCode;
  String.fromCharCode = function(...args) {
    const result = origFromCharCode.apply(null, args);
    if (args.length > 100) {
      trace.push({ kind: 'fromCharCode-many', n: args.length, sample: args.slice(0, 5), resultLen: result.length });
    }
    return result;
  };
  // String.fromCharCode.apply(null, uint8) is a common path
  // When apply is called, the args are spread.

  // Hook btoa to inspect what gets base64'd at top level (browser API)
  const origBtoa = window.btoa;
  if (origBtoa) {
    window.btoa = function(s) {
      try {
        const sample = typeof s === 'string' ? s.slice(0, 60) : String(s).slice(0, 60);
        trace.push({ kind: 'btoa', inputType: typeof s, len: typeof s === 'string' ? s.length : null, sample });
      } catch (e) {}
      return origBtoa(s);
    };
  }

  // Hook ArrayBuffer.prototype.toString explicitly (it's Object.prototype.toString)
  // But we can detect when *any* value with constructor=ArrayBuffer goes through String()
  const origObjToString = Object.prototype.toString;
  Object.prototype.toString = function() {
    const result = origObjToString.call(this);
    if (result === '[object ArrayBuffer]') {
      try {
        const stk = new Error().stack;
        // Capture only the first 3 frames after the toString line
        const frames = stk.split('\\n').slice(2, 6).join(' | ');
        trace.push({ kind: 'arrayBufferToString', byteLength: this.byteLength, where: frames.slice(0, 600) });
      } catch (e) { trace.push({ kind: 'arrayBufferToString-err', msg: e.message }); }
    }
    return result;
  };

  // Hook fetch to inspect the multipart body just before send
  const origFetch = window.fetch;
  window.fetch = function(url, init) {
    if (init && init.body) {
      try {
        if (init.body instanceof FormData || init.body?.entries) {
          const items = [];
          for (const [k, v] of init.body.entries()) {
            const t = typeof v === 'string' ? \`string(\${v.length})\` : (v?.constructor?.name || typeof v);
            const val = typeof v === 'string' ? (v.length < 80 ? v : v.slice(0, 60) + '...') : null;
            items.push({ k, t, v: val });
          }
          trace.push({ kind: 'fetch-formdata', url: String(url).slice(0, 80), items });
        }
      } catch (e) {}
    }
    return origFetch.apply(this, arguments);
  };

  // Periodically write trace to body dataset so the host can read it
  // back via DOM serialization.
  const flushTrace = () => {
    try {
      if (document.body) {
        document.body.setAttribute('data-aws-waf-trace',
          JSON.stringify(trace).slice(0, 30000));
      }
    } catch (e) {}
  };
  setInterval(flushTrace, 50);
  setTimeout(flushTrace, 100);
  setTimeout(flushTrace, 500);
  setTimeout(flushTrace, 1000);
  setTimeout(flushTrace, 3000);
  setTimeout(flushTrace, 6000);

  // Block navigation so the document.body keeps the trace for serialization.
  try {
    Object.defineProperty(window.location, 'href', {
      get() { return 'https://www.booking.com/'; },
      set(v) {
        flushTrace();
        // Do not actually navigate.
        try {
          if (document.body) {
            document.body.setAttribute('data-nav-blocked', String(v).slice(0, 200));
          }
        } catch (e) {}
      },
      configurable: true,
    });
  } catch (e) {
    trace.push({ kind: 'href-redefine-err', msg: e?.message });
  }
})();
</script>
<script type="text/javascript" src="https://www.booking.com/__challenge_`,
);

const result = await renderPage({
  html: tracedHtml,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 25_000,
  captureNetwork: false,
  // We need to read globalThis.__steerAwsWafTrace from the VM after render.
});

// Use the public API to read the trace from the page sandbox.
// The renderPage result includes scriptWarnings + finalUrl but not arbitrary globals.
// Workaround: use a synchronous DOM serialization point. We can't easily access
// the VM globals from outside, so the trace must be stored in the document somewhere.
// Solution: dump trace into document.body.dataset before navigation.

const body = (result as any).bodyHtml || (result as any).body || (result as any).html || "";
console.log("body length:", body.length);
const traceMatch = body.match(/data-aws-waf-trace="([^"]*)"/);
const navMatch = body.match(/data-nav-blocked="([^"]*)"/);
console.log("nav-blocked URL:", navMatch?.[1] ?? "(none)");
const rawTrace = traceMatch?.[1] ?? "";
// HTML-decode entities
const decoded = rawTrace
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">");
if (!decoded) {
  console.log("(no trace captured)");
} else {
  try {
    const parsed = JSON.parse(decoded);
    console.log(`\n=== Trace (${parsed.length} entries) ===`);
    for (const e of parsed) {
      console.log(JSON.stringify(e).slice(0, 800));
    }
  } catch (err) {
    console.log("trace parse error:", (err as any).message);
    console.log("raw trace[:1000]:", decoded.slice(0, 1000));
  }
}
