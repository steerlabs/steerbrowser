/**
 * Agent probe — drive a real navigation as an AI agent would, capture a
 * full-page screenshot, and report geometry for a set of selectors so we
 * can verify layout correctness (sidebar placement, overflow, stacking).
 *
 * Usage:
 *   STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/agentprobe.ts \
 *     <url> [outPng] [--rects=sel1,sel2,...] [--no-shot]
 */
import { writeFileSync } from "node:fs";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

function arg(prefix: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(prefix));
  return a ? a.slice(prefix.length) : undefined;
}

async function main() {
  const url = process.argv[2];
  const out = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : "/tmp/agentprobe.png";
  const noShot = process.argv.includes("--no-shot");
  const rectsArg = arg("--rects=");
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});

  const t0 = Date.now();
  const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const navMs = Date.now() - t0;
  const sessionId = (rt as unknown as { sessionId: string }).sessionId;

  console.log(JSON.stringify({
    url,
    finalUrl: rt.currentUrl,
    navMs,
    title: res.title,
    textLen: res.text?.length ?? 0,
    links: res.links?.length ?? 0,
    interactables: res.interactables?.length ?? 0,
    forms: res.forms?.length ?? 0,
  }));

  // Geometry probe: report viewport + bounding rects for requested selectors.
  const selectors = rectsArg ? rectsArg.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const geomExpr = `
    const sels = ${JSON.stringify(selectors)};
    const out = { vw: window.innerWidth, vh: window.innerHeight,
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      bodyW: document.body ? document.body.scrollWidth : 0, rects: {} };
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) { out.rects[s] = null; continue; }
      const r = el.getBoundingClientRect();
      out.rects[s] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }
    return out;
  `;
  try {
    const geom = await rt.evaluate(geomExpr, { includeObservation: false });
    console.log("GEOM", JSON.stringify(geom.value));
  } catch (e) {
    console.log("GEOM_ERR", e instanceof Error ? e.message : String(e));
  }

  if (!noShot) {
    const tShot = Date.now();
    const resp = await fetch(new URL("/sabp", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "page.visual", params: { sessionId, fullPage: true } }),
    });
    const json = await resp.json() as { result?: { visual?: { png?: string; data?: string; height?: number; width?: number } } };
    const v = json.result?.visual;
    const data = v?.png ?? v?.data;
    if (typeof data === "string") {
      const buf = Buffer.from(data, "base64");
      writeFileSync(out, buf);
      console.log("SHOT", out, buf.length, "bytes", `${v?.width}x${v?.height}`, `${Date.now() - tShot}ms`);
    } else {
      console.log("SHOT_NONE", JSON.stringify(json.result ?? json).slice(0, 400));
    }
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
