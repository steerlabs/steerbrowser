import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

const URLS = process.argv.slice(2);

async function triage(url: string) {
  const rt = new NativeRuntime(BASE, {});
  console.log(`\n========== ${url} ==========`);
  try {
    const res = await rt.load({ html: "", url, profile: P, timeout: 60000, scriptTimeout: 0 });
    const diag = await rt.getRuntimeDiagnostics?.();
    console.log("finalUrl:", rt.currentUrl);
    console.log("obs.title:", res.title);
    console.log("obs.links:", res.links?.length ?? 0, "| interactables:", res.interactables?.length ?? 0, "| text.len:", (res.text ?? "").length);
    const ch = (diag as any)?.challenge;
    const an = (diag as any)?.agentNext;
    if (ch) console.log("challenge:", JSON.stringify(ch).slice(0, 200));
    if (an) console.log("agentNext:", JSON.stringify(an).slice(0, 200));
    // What the V8 DOM actually contains right now (the evaluate path):
    const dom = (await rt.evaluate(`
      return {
        title: document.title,
        docLinks: document.querySelectorAll('a[href]').length,
        navLinks: document.querySelectorAll('nav a[href], aside a[href]').length,
        h1: (document.querySelector('h1')?.textContent||'').slice(0,80),
        hasHero: Boolean(document.querySelector('h1, [class*="hero" i]')),
        bodyTextLen: (document.body?.textContent||'').length,
        bodySample: (document.body?.textContent||'').replace(/\\s+/g,' ').trim().slice(0,160)
      };
    `, { includeObservation: false })).value;
    console.log("v8.dom:", JSON.stringify(dom));
  } catch (e) {
    console.log("ERROR:", (e as Error).message);
  } finally {
    await rt.close().catch(() => {});
  }
}

for (const u of URLS) await triage(u);
