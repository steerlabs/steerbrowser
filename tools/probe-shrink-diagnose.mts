/**
 * Diagnose where renderer drops content. Capture both raw and rendered
 * HTML, then summarize what's in each: doctype, root tag, byte length,
 * tag-by-tag size, biggest <script> length, biggest <style> length.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

const profile = getDefaultProfile();

interface Summary {
  bytes: number;
  doctype: string;
  rootTag: string;
  rootAttrs: string;
  headBytes: number;
  bodyBytes: number;
  noscriptBytes: number;
  numScripts: number;
  totalScriptBytes: number;
  largestScriptBytes: number;
  numStyles: number;
  totalStyleBytes: number;
  numLinks: number;
  numMetaTags: number;
  numTextNodes: number;
  bodyClass: string;
  htmlSnippet: string;
}

function summarize(html: string): Summary {
  const doctypeMatch = html.match(/<!doctype[^>]*>/i);
  const rootMatch = html.match(/<html\b([^>]*)>/i);
  const headMatch = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  const bodyMatch = html.match(/<body\b([^>]*)>([\s\S]*?)<\/body>/i);
  const noscriptMatches = Array.from(html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi));
  const scriptMatches = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi));
  const styleMatches = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi));
  const linkMatches = Array.from(html.matchAll(/<link\b[^>]*>/gi));
  const metaMatches = Array.from(html.matchAll(/<meta\b[^>]*>/gi));
  const totalScriptBytes = scriptMatches.reduce((s, m) => s + m[1].length, 0);
  const largestScriptBytes = scriptMatches.reduce((s, m) => Math.max(s, m[1].length), 0);
  const totalStyleBytes = styleMatches.reduce((s, m) => s + m[1].length, 0);
  const noscriptBytes = noscriptMatches.reduce((s, m) => s + m[1].length, 0);

  return {
    bytes: html.length,
    doctype: doctypeMatch?.[0] ?? "(missing)",
    rootTag: rootMatch ? "<html>" : "(no <html>)",
    rootAttrs: (rootMatch?.[1] ?? "").trim().slice(0, 200),
    headBytes: headMatch?.[1].length ?? 0,
    bodyBytes: bodyMatch?.[2].length ?? 0,
    noscriptBytes,
    numScripts: scriptMatches.length,
    totalScriptBytes,
    largestScriptBytes,
    numStyles: styleMatches.length,
    totalStyleBytes,
    numLinks: linkMatches.length,
    numMetaTags: metaMatches.length,
    numTextNodes: 0,
    bodyClass: (bodyMatch?.[1] ?? "").match(/class="([^"]*)"/)?.[1] ?? "",
    htmlSnippet: html.slice(0, 800),
  };
}

function diff(label: string, raw: Summary, rendered: Summary): void {
  console.log(`\n=== ${label} ===`);
  console.log(`bytes: raw=${raw.bytes} rendered=${rendered.bytes} delta=${rendered.bytes - raw.bytes}`);
  console.log(`doctype: raw=${raw.doctype.slice(0, 60)} | rendered=${rendered.doctype.slice(0, 60)}`);
  console.log(`<html>: raw=${raw.rootTag} attrs="${raw.rootAttrs}" | rendered=${rendered.rootTag} attrs="${rendered.rootAttrs}"`);
  console.log(`head: raw=${raw.headBytes} rendered=${rendered.headBytes}`);
  console.log(`body: raw=${raw.bodyBytes} rendered=${rendered.bodyBytes}`);
  console.log(`noscript: raw=${raw.noscriptBytes} rendered=${rendered.noscriptBytes}`);
  console.log(`scripts: raw n=${raw.numScripts} bytes=${raw.totalScriptBytes} largest=${raw.largestScriptBytes} | rendered n=${rendered.numScripts} bytes=${rendered.totalScriptBytes} largest=${rendered.largestScriptBytes}`);
  console.log(`styles: raw n=${raw.numStyles} bytes=${raw.totalStyleBytes} | rendered n=${rendered.numStyles} bytes=${rendered.totalStyleBytes}`);
  console.log(`<link>: raw=${raw.numLinks} | rendered=${rendered.numLinks}`);
  console.log(`<meta>: raw=${raw.numMetaTags} | rendered=${rendered.numMetaTags}`);
  console.log(`body class: raw="${raw.bodyClass.slice(0, 60)}" | rendered="${rendered.bodyClass.slice(0, 60)}"`);
}

async function fetchAndRender(url: string) {
  const jar = new CookieJar();
  const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 25_000 });
  const raw = await r.response.text();
  const result = await renderPage({
    html: raw,
    url: r.finalUrl,
    profile,
    cookieJar: jar,
    timeout: 20_000,
    scriptTimeout: 12_000,
    captureNetwork: false,
  });
  return { raw, rendered: (result as any).html ?? "" };
}

const URL_ARG = process.argv[2] ?? "https://www.google.com/search?q=steerbrowser";

const { raw, rendered } = await fetchAndRender(URL_ARG);
const rawS = summarize(raw);
const renS = summarize(rendered);
diff(URL_ARG, rawS, renS);

// Show first 1500 chars of both for visual diff
console.log(`\n--- raw[0..1500] ---\n${raw.slice(0, 1500)}`);
console.log(`\n--- rendered[0..1500] ---\n${rendered.slice(0, 1500)}`);
