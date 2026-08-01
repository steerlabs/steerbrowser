/**
 * Patch canPlayType to log every (type, result) tuple, run the VM,
 * dump results. Used to map plv2's MIME probes so we can align returns
 * with real Chrome.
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
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h = await r2.response.text();

const rt = new PageRuntime();
await rt.load({
  html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false,
  postFacadeHook: (win: any) => {
    try {
      win.__canPlayLog = [];
      for (const protoName of ["HTMLMediaElement", "HTMLVideoElement", "HTMLAudioElement"]) {
        const proto = win[protoName]?.prototype;
        if (!proto || typeof proto.canPlayType !== "function") continue;
        const orig = proto.canPlayType;
        Object.defineProperty(proto, "canPlayType", {
          value: function(type: any) {
            const r = orig.call(this, type);
            win.__canPlayLog.push([protoName, String(type), r]);
            return r;
          }, writable: true, configurable: true, enumerable: false,
        });
      }
      if (typeof win.MediaSource?.isTypeSupported === "function") {
        const orig = win.MediaSource.isTypeSupported;
        win.MediaSource.isTypeSupported = function(type: any) {
          const r = orig.call(this, type);
          win.__canPlayLog.push(["MSE", String(type), r]);
          return r;
        };
      }
    } catch (e: any) {
      (win.__canPlayLog ??= []).push(["ERR", String(e?.message ?? e)]);
    }
  },
} as any);
await new Promise(r => setTimeout(r, 3000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    try {
      const audio = document.createElement('audio');
      const video = document.createElement('video');
      const safe = (fn) => { try { return fn(); } catch(e) { return 'THREW:' + e.message; } };
      const tests = [
        ['a.canPlayType(video/mp4)', safe(() => audio.canPlayType('video/mp4'))],
        ['v.canPlayType(video/webm)', safe(() => video.canPlayType('video/webm'))],
        ['a.canPlayType(audio/mp4)', safe(() => audio.canPlayType('audio/mp4'))],
        ['a.canPlayType(audio/mpeg)', safe(() => audio.canPlayType('audio/mpeg'))],
        ['typeof Audio', typeof Audio],
        ['audioTracks', safe(() => !!audio.audioTracks)],
        ['videoTracks', safe(() => !!video.videoTracks)],
        ['textTracks', safe(() => !!audio.textTracks)],
        ['mediaCapabilities', safe(() => !!navigator.mediaCapabilities)],
        ['mediaCapabilities.decodingInfo', safe(() => typeof navigator.mediaCapabilities.decodingInfo)],
        ['networkState', safe(() => audio.networkState)],
        ['readyState', safe(() => audio.readyState)],
        ['audioProtoProps', safe(() => Object.getOwnPropertyNames(Object.getPrototypeOf(audio)).length)],
        ['new Audio() works', safe(() => String(!!(new Audio())))],
        ['new Audio().canPlayType(mp4)', safe(() => new Audio().canPlayType('audio/mp4'))],
      ];
      return JSON.stringify({log: window.__canPlayLog || [], tests});
    } catch (err) {
      return JSON.stringify({ ERR: String(err && err.message || err) });
    }
  ` },
});
await rt.close();
const result = JSON.parse(String((probe as any).evaluationResult));
console.log(`canPlayType calls during VM: ${result.log.length}`);
for (const entry of result.log) console.log(`  [${entry[0]}] ${JSON.stringify(entry[1])} -> ${JSON.stringify(entry[2])}`);
console.log(`\nManual probe:`);
for (const [k, v] of result.tests) console.log(`  ${k}: ${JSON.stringify(v)}`);
fs.writeFileSync("/tmp/canplay-probes.json", JSON.stringify(result, null, 2));
process.exit(0);
