/**
 * Schedule a HOST-side Node setTimeout BEFORE the load + render cycle.
 * Confirm whether Node's own setTimeout fires reliably while we run
 * the YT bundle.
 */
import { fetchDocumentWithChallengeHandling } from "../src/navigation/document-loader.ts";
import { CookieJar } from "../src/browser/cookies.ts";
import { selectProfile } from "../src/fingerprint/profiles.ts";
import { PageRuntime } from "../src/renderer/engine.ts";

const profile = selectProfile(7);
const cookieJar = new CookieJar();
const fetched = await fetchDocumentWithChallengeHandling("https://www.youtube.com/", { profile, cookieJar, timeout: 30_000 });

const t0 = Date.now();
const fires: number[] = [];
const intervalId = setInterval(() => {
  fires.push(Date.now() - t0);
}, 500);

const runtime = new PageRuntime();

try {
  await runtime.load({
    html: fetched.html,
    url: fetched.finalUrl,
    profile,
    cookieJar: fetched.cookieJar,
    timeout: 35_000,
    scriptTimeout: 22_000,
    captureNetwork: true,
  });

  console.log("After load. Host fires so far:", fires.slice(0, 50));
  console.log("Host T0+:", Date.now() - t0, "ms");

  await new Promise((r) => setTimeout(r, 5000));

  console.log("After 5s sleep. Host fires:", fires.slice(0, 80));
  console.log("Host T0+:", Date.now() - t0, "ms");
} catch (e) {
  console.log("FATAL", e instanceof Error ? `${e.message}\n${e.stack}` : String(e));
} finally {
  clearInterval(intervalId);
  await runtime.close();
}
process.exit(0);
