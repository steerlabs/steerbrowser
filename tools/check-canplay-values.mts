import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const audio = document.createElement('audio');
  const video = document.createElement('video');
  const TESTS = [
    ['audio/ogg; codecs="vorbis"', audio],
    ['audio/mpeg;', audio],
    ['audio/mpegurl;', audio],
    ['audio/wav; codecs="1"', audio],
    ['audio/x-m4a;', audio],
    ['audio/aac;', audio],
    ['audio/3gpp;', audio],
    ['audio/flac;', audio],
    ['audio/mp4;', audio],
    ['audio/mp3;', audio],
    ['audio/webm;', audio],
    ['video/ogg; codecs="theora"', video],
    ['video/mp4; codecs="avc1.42E01E"', video],
    ['video/webm; codecs="vp8, vorbis"', video],
    ['video/3gpp;', video],
    ['video/mpeg;', video],
    ['video/mp4; codecs="av01.0.08M.08"', video],
    ['video/x-matroska;', video],
    ['video/quicktime;', video],
  ];
  const out = {};
  for (const [mime, el] of TESTS) out[mime] = el.canPlayType(mime);
  return JSON.stringify(out, null, 2);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
