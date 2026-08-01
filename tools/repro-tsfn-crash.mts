/**
 * Isolating reproducer for the V8 ThreadSafeFunction crash that fires
 * during the second navigateCdp call. Tests at progressively higher
 * layers to localize:
 *   A: just 2 impit fetches (no chromeFetch wrapper)
 *   B: 2 chromeFetch calls (our wrapper, no renderer)
 *   C: 2 BrowserSession.navigateCdp calls (full stack)
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const which = process.argv[2] ?? "B";
const profile = getDefaultProfile();
const jar = new CookieJar();

async function levelA(): Promise<void> {
  const { Impit } = await import("impit");
  const client = new Impit({ browser: "chrome" });
  const r1 = await client.fetch("https://www.amazon.com/dp/B0DGHMNQ5Z");
  const t1 = await r1.text();
  console.log(`A1: ${r1.status} ${t1.length}b`);
  const r2 = await client.fetch("https://www.amazon.com/product-reviews/B0DGHMNQ5Z/");
  const t2 = await r2.text();
  console.log(`A2: ${r2.status} ${t2.length}b`);
}

async function levelB(): Promise<void> {
  const r1 = await chromeFetch("https://www.amazon.com/dp/B0DGHMNQ5Z", { profile, cookieJar: jar, timeout: 15_000 });
  const t1 = await r1.response.text();
  console.log(`B1: ${r1.response.status} ${t1.length}b`);
  const r2 = await chromeFetch("https://www.amazon.com/product-reviews/B0DGHMNQ5Z/", { profile, cookieJar: jar, timeout: 15_000 });
  const t2 = await r2.response.text();
  console.log(`B2: ${r2.response.status} ${t2.length}b`);
}

async function levelC(): Promise<void> {
  const { BrowserSession } = await import("../src/session/browser-session.js");
  const fakeStorage = new Map();
  const fakeCtx: any = {
    id: { toString: () => "x", equals: () => false, name: "x" },
    storage: {
      get: async (k: string) => fakeStorage.get(k),
      put: async (k: string, v: unknown) => { fakeStorage.set(k, v); },
      delete: async (k: string) => { fakeStorage.delete(k); },
      deleteAll: async () => { fakeStorage.clear(); },
      setAlarm: async () => {},
      getAlarm: async () => null,
      deleteAlarm: async () => {},
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  };
  const session = new BrowserSession(fakeCtx, { SESSIONS: {} } as any);
  const r1 = await session.navigateCdp("https://www.amazon.com/dp/B0DGHMNQ5Z");
  console.log(`C1: ${r1.title?.slice(0, 80)}`);
  const r2 = await session.navigateCdp("https://www.amazon.com/product-reviews/B0DGHMNQ5Z/");
  console.log(`C2: ${r2.title?.slice(0, 80)}`);
}

async function levelD(): Promise<void> {
  // C1's renderer pass, then NO further navigateCdp — just a plain
  // chromeFetch and exit. If this crashes, the crash is leftover state
  // from the renderer, not from the second navigation.
  const { BrowserSession } = await import("../src/session/browser-session.js");
  const fakeStorage = new Map();
  const fakeCtx: any = {
    id: { toString: () => "x", equals: () => false, name: "x" },
    storage: {
      get: async (k: string) => fakeStorage.get(k),
      put: async (k: string, v: unknown) => { fakeStorage.set(k, v); },
      delete: async (k: string) => { fakeStorage.delete(k); },
      deleteAll: async () => { fakeStorage.clear(); },
      setAlarm: async () => {},
      getAlarm: async () => null,
      deleteAlarm: async () => {},
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  };
  const session = new BrowserSession(fakeCtx, { SESSIONS: {} } as any);
  const r1 = await session.navigateCdp("https://www.amazon.com/dp/B0DGHMNQ5Z");
  console.log(`D1: ${r1.title?.slice(0, 80)}`);
  // Hypothesis test: explicitly close the session's resident runtime
  // before exit. If this cleans the crash, the leak is the renderer
  // not being closed on session teardown.
  if (process.env.D_CLOSE_RUNTIME === "1") {
    console.log("D: calling resetRuntime…");
    await (session as any).resetRuntime();
    console.log("D: resetRuntime done");
  }
  console.log("D-mid: about to exit, no second navigation");
}

async function levelF(): Promise<void> {
  // Minimal: just instantiate a PageRuntime with empty HTML, then exit.
  // If this crashes at exit, the leak is in renderer setup itself —
  // not script side effects.
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html: "<!doctype html><html><head><title>x</title></head><body><p>hi</p></body></html>",
    url: "https://example.com/",
    profile,
    cookieJar: jar,
    timeout: 5_000,
  });
  await rt.close();
  console.log("F: clean load+close");
}

async function levelG(): Promise<void> {
  // Loads HTML with ONE inline script that does NOTHING. To see if the
  // mere presence of script execution leaks something.
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html: `<!doctype html><html><head><title>x</title><script>var a=1;</script></head><body><p>hi</p></body></html>`,
    url: "https://example.com/",
    profile,
    cookieJar: jar,
    timeout: 5_000,
  });
  await rt.close();
  console.log("G: clean load+close with inline script");
}

async function levelH(): Promise<void> {
  // HTML with a fetch() in inline script. Tests whether script-side
  // fetch() crosses the napi boundary in a way that leaks TSFNs.
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html: `<!doctype html><html><head><title>x</title><script>fetch("https://example.com/").then(r=>r.text()).then(t=>document.title=t.length+"")</script></head><body><p>hi</p></body></html>`,
    url: "https://example.com/",
    profile,
    cookieJar: jar,
    timeout: 8_000,
  });
  await rt.close();
  console.log("H: clean load+close with fetch script");
}

async function levelI(): Promise<void> {
  // OfflineAudioContext — common fingerprint surface that wires
  // through node-web-audio-api or libsteer_render audio bridge.
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  const audioScript = `
    try {
      var ctx = new OfflineAudioContext(1, 44100, 44100);
      var osc = ctx.createOscillator();
      osc.connect(ctx.destination);
      osc.start(0);
      ctx.startRendering().then(buf => { document.title = String(buf.length); });
    } catch(e) { document.title = "audio error: " + e.message; }
  `;
  await rt.load({
    html: `<!doctype html><html><head><title>x</title><script>${audioScript}</script></head><body><p>hi</p></body></html>`,
    url: "https://example.com/",
    profile,
    cookieJar: jar,
    timeout: 8_000,
  });
  await rt.close();
  console.log("I: clean load+close with audio script");
}

async function levelJ(): Promise<void> {
  // Run Amazon PDP through PageRuntime directly (no BrowserSession). If
  // this crashes at exit, the leak is somewhere Amazon's scripts touch
  // in our renderer pipeline.
  const r = await chromeFetch("https://www.amazon.com/dp/B0DGHMNQ5Z", { profile, cookieJar: jar, timeout: 15_000 });
  const html = await r.response.text();
  console.log(`J: fetched ${html.length}b`);
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 30_000,
    captureNetwork: true,
  });
  await rt.close();
  console.log(`J: rendered + closed`);
}

async function levelK(): Promise<void> {
  // Like J, but ALSO call runtime.render() afterward — exactly what
  // loadWithRuntime does when the page isn't auto-hydrated. If this
  // crashes at exit, the leak is in render(), not load().
  const r = await chromeFetch("https://www.amazon.com/dp/B0DGHMNQ5Z", { profile, cookieJar: jar, timeout: 15_000 });
  const html = await r.response.text();
  console.log(`K: fetched ${html.length}b`);
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 30_000,
    captureNetwork: true,
  });
  console.log(`K: load done, calling render…`);
  await rt.render({ captureNetwork: true, scriptTimeout: 5_000 });
  console.log(`K: render done`);
  await rt.close();
  console.log(`K: closed`);
}

async function levelL(): Promise<void> {
  // Inline what BrowserSession.loadWithRuntime does, but NO BrowserSession.
  // chromeFetch → PageRuntime.load → hydration poll → PageRuntime.render
  // → no close (mirrors BrowserSession leaving runtime resident).
  const r = await chromeFetch("https://www.amazon.com/dp/B0DGHMNQ5Z", { profile, cookieJar: jar, timeout: 15_000 });
  const html = await r.response.text();
  console.log(`L: fetched ${html.length}b`);
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  const initial = await rt.load({
    html,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 30_000,
    captureNetwork: true,
  });
  console.log(`L: load done`);
  // hydration poll like loadWithRuntime
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now();
    await new Promise(r => setTimeout(r, Math.min(250, remainingMs)));
  }
  await rt.render({ captureNetwork: true, scriptTimeout: Math.max(250, deadline - Date.now()) });
  console.log(`L: render done — exiting WITHOUT close (matching BrowserSession resident-runtime model)`);
}

async function levelM(): Promise<void> {
  // Like I (audio script) but NO rt.close() at end. Tests if
  // node-web-audio-api's TSFNs are the leak source.
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  const audioScript = `
    var ctx = new OfflineAudioContext(1, 44100, 44100);
    var osc = ctx.createOscillator();
    osc.connect(ctx.destination);
    osc.start(0);
    ctx.startRendering().then(buf => { document.title = String(buf.length); });
  `;
  await rt.load({
    html: `<!doctype html><html><head><title>x</title><script>${audioScript}</script></head><body><p>hi</p></body></html>`,
    url: "https://example.com/",
    profile,
    cookieJar: jar,
    timeout: 8_000,
  });
  console.log("M: loaded with audio script — no close");
}

async function levelN(): Promise<void> {
  // Like J (Amazon PDP through PageRuntime directly) but NO close.
  // Compare: J was clean, J without close should localize whether the
  // leak is in scripts running in renderer.
  const r = await chromeFetch("https://www.amazon.com/dp/B0DGHMNQ5Z", { profile, cookieJar: jar, timeout: 15_000 });
  const html = await r.response.text();
  console.log(`N: fetched ${html.length}b`);
  const { PageRuntime } = await import("../src/renderer/engine.js");
  const rt = new PageRuntime();
  await rt.load({
    html,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 30_000,
    captureNetwork: true,
  });
  console.log(`N: loaded — no close`);
}

async function levelE(): Promise<void> {
  // C1 then just a tlsFetch (no renderer for second). If crashes, the
  // crash is leftover from renderer + ANY subsequent fetch.
  const { BrowserSession } = await import("../src/session/browser-session.js");
  const fakeStorage = new Map();
  const fakeCtx: any = {
    id: { toString: () => "x", equals: () => false, name: "x" },
    storage: {
      get: async (k: string) => fakeStorage.get(k),
      put: async (k: string, v: unknown) => { fakeStorage.set(k, v); },
      delete: async (k: string) => { fakeStorage.delete(k); },
      deleteAll: async () => { fakeStorage.clear(); },
      setAlarm: async () => {},
      getAlarm: async () => null,
      deleteAlarm: async () => {},
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
  };
  const session = new BrowserSession(fakeCtx, { SESSIONS: {} } as any);
  const r1 = await session.navigateCdp("https://www.amazon.com/dp/B0DGHMNQ5Z");
  console.log(`E1: ${r1.title?.slice(0, 80)}`);
  const r2 = await chromeFetch("https://www.amazon.com/product-reviews/B0DGHMNQ5Z/", { profile, cookieJar: jar, timeout: 15_000 });
  const t2 = await r2.response.text();
  console.log(`E2: ${r2.response.status} ${t2.length}b`);
}

if (which === "A") await levelA();
else if (which === "B") await levelB();
else if (which === "C") await levelC();
else if (which === "D") await levelD();
else if (which === "E") await levelE();
else if (which === "F") await levelF();
else if (which === "G") await levelG();
else if (which === "H") await levelH();
else if (which === "I") await levelI();
else if (which === "J") await levelJ();
else if (which === "K") await levelK();
else if (which === "L") await levelL();
else if (which === "M") await levelM();
else if (which === "N") await levelN();
console.log(`level ${which} OK`);
