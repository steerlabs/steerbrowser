/**
 * Use the new `postFacadeHook` on rt.load to install tracing wrappers
 * AFTER applyRuntimeFacades finishes — so our wrappers survive both
 * facade passes (pre-doc.write and post-doc.write) and stay in place
 * when the VM runs.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h = await r2.response.text();

const rt = new PageRuntime();
await rt.load({
  html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false,
  postFacadeHook: (win: any) => {
    try {
      if (!win.__ddTrace) win.__ddTrace = [];
      const log = win.__ddTrace;
      const SKIP: Record<string, number> = { hasOwnProperty: 1, constructor: 1, toString: 1, valueOf: 1,
        __proto__: 1, __defineGetter__: 1, __defineSetter__: 1,
        __lookupGetter__: 1, __lookupSetter__: 1,
        propertyIsEnumerable: 1, isPrototypeOf: 1, toLocaleString: 1 };
      const wrapProp = (obj: any, prop: string, name: string) => {
        if (SKIP[prop]) return;
        try {
          const desc = Object.getOwnPropertyDescriptor(obj, prop);
          if (!desc || !desc.configurable) return;
          if (desc.get) {
            const origGet = desc.get;
            Object.defineProperty(obj, prop, {
              configurable: true, enumerable: desc.enumerable,
              get: function() { log.push(name); return origGet.call(this); },
              set: desc.set,
            });
          } else if ("value" in desc) {
            let v = desc.value;
            Object.defineProperty(obj, prop, {
              configurable: true, enumerable: desc.enumerable,
              get: function() { log.push(name); return v; },
              set: function(nv: unknown) { v = nv; },
            });
          }
        } catch {}
      };
      const wrapAll = (obj: any, prefix: string) => {
        if (!obj) return;
        try {
          const names = Object.getOwnPropertyNames(obj);
          for (const k of names) wrapProp(obj, k, prefix + "." + k);
        } catch {}
      };
      wrapAll(Object.getPrototypeOf(win.navigator), "nav");
      wrapAll(Object.getPrototypeOf(win.document), "doc");
      wrapAll(Object.getPrototypeOf(win.screen), "screen");
      wrapAll(Object.getPrototypeOf(win), "win");
      wrapAll(Object.getPrototypeOf(win.performance), "perf");
      log.push("POST-FACADE SHIM INSTALLED @ " + Date.now());
    } catch (err: any) {
      (win.__ddTrace ??= []).push("POST-FACADE ERR: " + err?.message);
    }
  },
} as any);

// Allow VM to run
await new Promise(r => setTimeout(r, 2000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: {
    expression: `return JSON.stringify({
      first60: (window.__ddTrace || []).slice(0, 60),
      mid: (window.__ddTrace || []).slice(60, 100),
      logLen: (window.__ddTrace || []).length,
    });`,
  },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log("logLen:", r.logLen);
console.log("\nFirst 60 accesses:");
for (let i = 0; i < (r.first60?.length ?? 0); i++) console.log(`  [${String(i).padStart(3)}] ${r.first60[i]}`);
console.log("\nMid (60-100):");
for (let i = 0; i < (r.mid?.length ?? 0); i++) console.log(`  [${String(i + 60).padStart(3)}] ${r.mid[i]}`);
process.exit(0);
