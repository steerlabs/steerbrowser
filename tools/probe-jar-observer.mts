/**
 * Monkey-patch CookieJar.setCookie to log every cookie mutation during
 * render — no page-side injection needed.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

// Observer — patch both entry points
const log: Array<{ via: string; name?: string; raw?: string; t: number }> = [];
console.log("jar identity before patch:", (jar as any).__id = Math.random().toString(36).slice(2, 8));
const origSetCookie = (jar as any).setCookie.bind(jar);
(jar as any).setCookie = (cookie: any) => {
  console.error(`[obs.setCookie] ${cookie.name}`);
  log.push({ via: "setCookie", name: cookie.name, raw: String(cookie.value || "").slice(0, 40), t: Date.now() });
  return origSetCookie(cookie);
};
const origSetDoc = (jar as any).setDocumentCookie.bind(jar);
(jar as any).setDocumentCookie = (url: string, str: string) => {
  console.error(`[obs.setDocumentCookie] ${str.slice(0,60)}`);
  log.push({ via: "setDocumentCookie", raw: String(str || "").slice(0, 120), t: Date.now() });
  return origSetDoc(url, str);
};
const origUpdateFromResp = (jar as any).updateFromResponse.bind(jar);
(jar as any).updateFromResponse = (url: string, response: any) => {
  console.error(`[obs.updateFromResponse] ${url.slice(-50)}`);
  log.push({ via: "updateFromResponse", raw: url.slice(-60), t: Date.now() });
  return origUpdateFromResp(url, response);
};
// Sanity check: our patches should be present
console.log("setCookie patched?", (jar as any).setCookie.toString().includes("log.push"));
console.log("setDocumentCookie patched?", (jar as any).setDocumentCookie.toString().includes("log.push"));

const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
console.log(`/sf: ${r1.response.status} ${html1.length}B; cookies so far: ${log.length}`);

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const t0 = log.length;
await runtime.render({
  scriptTimeout: 90_000,
  evaluation: {
    expression: `
      await new Promise(function(resolve){ setTimeout(resolve, 10000); });
      return "ok";
    `,
    timeout: 60_000,
  },
});

console.log(`\nJar mutations during render+wait (${log.length - t0} total):`);
for (const entry of log.slice(t0)) {
  console.log(`  [${entry.via}] ${entry.name ?? ""} ${entry.raw ?? ""}`);
}

console.log(`\nJar FINAL state (${jar.getCookies().length}):`);
for (const c of jar.getCookies().sort((a, b) => a.name.localeCompare(b.name))) {
  console.log(`  ${c.name} (domain=${c.domain}) = ${c.value.slice(0, 40)}`);
}
await runtime.close();
process.exit(0);
