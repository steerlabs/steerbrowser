import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const url = process.argv[2] ?? "https://gitlab.com/explore";
const scriptTimeout = Number(process.argv[3] ?? "8000");

const rt = new NativeRuntime(BASE, {});
console.log(`scriptTimeout=${scriptTimeout}`);
await rt.load({ html: "", url, profile: P, timeout: 90000, scriptTimeout });
const diag = await rt.getRuntimeDiagnostics();
console.log("=== runtime diagnostics ===");
console.log(JSON.stringify(diag, null, 2).slice(0, 3000));
const dom = (await rt.evaluate(`
  return {
    title: document.title,
    docLinks: document.querySelectorAll('a[href]').length,
    bodyTextLen: (document.body?.textContent||'').length,
    htmlLen: document.documentElement.outerHTML.length,
    scripts: document.querySelectorAll('script').length,
    hasGonForm: Boolean(document.querySelector('form')),
    projectCards: document.querySelectorAll('.project-row, .projects-list, [data-testid*="project"]').length,
  };
`, { includeObservation: false })).value;
console.log("=== dom after scriptTimeout=8000 ===");
console.log(JSON.stringify(dom, null, 2));
await rt.close();
