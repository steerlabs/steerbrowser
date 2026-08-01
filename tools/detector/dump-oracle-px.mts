#!/usr/bin/env tsx
/**
 * Dump the PerimeterX challenge body seen by the pinned real Chrome 147
 * oracle when it hits Zillow. Used to identify where PX runs its
 * fingerprint collection (Round D5 Track 2 Phase 2).
 *
 * Run:  tsx tools/detector/dump-oracle-px.mts
 * Output: /tmp/zillow-oracle-px.html plus a summary of discovered
 *         collection surfaces (inline scripts, Worker sources, iframe src).
 */
import { writeFileSync } from "node:fs";
import { launchOracle } from "./oracle-chrome.mts";

const URL = "https://www.zillow.com/austin-tx/";
const OUT_PATH = "/tmp/zillow-oracle-px.html";

const oracle = await launchOracle();
try {
  await oracle.navigate(URL);
  // PerimeterX challenge loads asynchronously; wait for the page to
  // quiesce before grabbing the document.
  await new Promise((r) => setTimeout(r, 6000));
  const { value } = await oracle.eval<any>(
    `
    (() => {
      const html = document.documentElement ? document.documentElement.outerHTML : "";
      const scripts = Array.from(document.querySelectorAll("script")).map((s, i) => ({
        idx: i,
        src: s.src || null,
        inlineLen: s.src ? 0 : (s.textContent || "").length,
        inlineHead: s.src ? "" : (s.textContent || "").slice(0, 160),
      }));
      const iframes = Array.from(document.querySelectorAll("iframe")).map((f) => ({
        src: f.src,
        id: f.id,
        name: f.name,
      }));
      const workerHints = (performance.getEntriesByType("resource") || []).filter((r) =>
        /worker|\\.js/.test(r.name) && (r.initiatorType === "other" || /worker/i.test(r.name))
      ).map((r) => ({ url: r.name, initiator: r.initiatorType }));
      return { html, scripts, iframes, workerHints };
    })()
    `,
    false,
  );
  const html = String(value?.html ?? "");
  writeFileSync(OUT_PATH, html);
  console.log(`wrote ${OUT_PATH} (${html.length} bytes)`);
  console.log("scripts:", JSON.stringify(value?.scripts ?? [], null, 2).slice(0, 4000));
  console.log("iframes:", JSON.stringify(value?.iframes ?? [], null, 2));
  console.log("workerHints:", JSON.stringify(value?.workerHints ?? [], null, 2));

  // Classify — PerimeterX classes typically start `LGLeeN-`.
  const pxBlock = /LGLeeN-|_px3|_pxCaptcha|Press\s*&\s*Hold|PerimeterX/.test(html);
  const realZillow = /zpid|listingData|__NEXT_DATA__/.test(html);
  console.log(`pxBlock=${pxBlock} realZillow=${realZillow}`);
} finally {
  await oracle.close();
}
