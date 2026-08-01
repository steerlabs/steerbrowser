/**
 * Capture our renderer's exact mp_verify POST bodies and diff against
 * real Chrome's. The two should match modulo random session bytes.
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
console.log(`fresh fetch status=${first.response.status} bytes=${html1.length}`);

const result = await renderPage({
  html: html1,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 25_000,
  captureNetwork: true,
});

const log = (result as any).networkLog?.entries ?? [];
console.log(`\n=== Network log (${log.length} entries) ===`);
for (const e of log) {
  console.log(`\n--- ${e.method} ${e.status ?? "?"} ${e.url} ---`);
  if (typeof e.requestBody === "string") {
    console.log(`req(${e.requestBody.length}):`);
    console.log(e.requestBody);
  } else if (e.requestBody) {
    console.log(`req: ${typeof e.requestBody} ${e.requestBody.constructor?.name}`);
    try {
      const arr: any[] = [];
      for (const [k, v] of (e.requestBody as any).entries?.() ?? []) {
        arr.push([k, typeof v === "string" ? v.slice(0, 600) : `<${v?.constructor?.name}>`]);
      }
      console.log(`  formData: ${JSON.stringify(arr)}`);
    } catch (err: any) {
      console.log(`  err: ${err?.message}`);
    }
  }
  if (typeof e.responseBody === "string") {
    console.log(`res(${e.responseBody.length}):`);
    console.log(e.responseBody.slice(0, 1500));
  }
}
