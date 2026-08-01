/**
 * Trace EVERY runVmScriptInContext call to find the slow ones.
 */
import { fetchDocumentWithChallengeHandling } from "../src/navigation/document-loader.ts";
import { CookieJar } from "../src/browser/cookies.ts";
import { selectProfile } from "../src/fingerprint/profiles.ts";
import { PageRuntime } from "../src/renderer/engine.ts";

const profile = selectProfile(7);
const cookieJar = new CookieJar();
const fetched = await fetchDocumentWithChallengeHandling("https://www.youtube.com/", { profile, cookieJar, timeout: 30_000 });

const runtime = new PageRuntime();
const t0 = Date.now();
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
  console.log(`Load completed in ${Date.now() - t0}ms`);
} finally {
  await runtime.close();
  const trace = (globalThis as any).__steerVmRunTrace as Array<{ filename: string; ms: number }>;
  if (trace) {
    console.log(`\nTotal vm.runInContext calls: ${trace.length}`);
    const byFile = new Map<string, { count: number; totalMs: number; maxMs: number }>();
    for (const t of trace) {
      const e = byFile.get(t.filename) ?? { count: 0, totalMs: 0, maxMs: 0 };
      e.count++;
      e.totalMs += t.ms;
      e.maxMs = Math.max(e.maxMs, t.ms);
      byFile.set(t.filename, e);
    }
    const sorted = Array.from(byFile.entries()).sort((a, b) => b[1].totalMs - a[1].totalMs);
    console.log("\n=== By script filename (top 30) ===");
    for (const [f, info] of sorted.slice(0, 30)) {
      const fname = f.length > 100 ? f.slice(0, 50) + "...[" + f.length + "]" + f.slice(-30) : f;
      console.log(`${info.count.toString().padStart(5)}x  total=${info.totalMs.toString().padStart(6)}ms  max=${info.maxMs.toString().padStart(5)}ms  ${fname}`);
    }
    const totalMs = trace.reduce((a, b) => a + b.ms, 0);
    console.log(`\nTotal vm.runInContext time: ${totalMs}ms across ${trace.length} calls`);
    const slowest = trace.slice().sort((a, b) => b.ms - a.ms).slice(0, 10);
    console.log("\n=== Top 10 slowest individual calls ===");
    for (const t of slowest) {
      const fname = t.filename.length > 100 ? t.filename.slice(0, 100) + "..." : t.filename;
      console.log(`${t.ms.toString().padStart(6)}ms  ${fname}`);
    }
  }
}
process.exit(0);
