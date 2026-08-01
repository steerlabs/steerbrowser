#!/usr/bin/env tsx
/**
 * DOM prototype chain integrity audit.
 *
 * Chrome's DOM hierarchy has a specific shape, e.g.:
 *   HTMLCanvasElement.prototype.__proto__ === HTMLElement.prototype
 *   HTMLElement.prototype.__proto__       === Element.prototype
 *   Element.prototype.__proto__           === Node.prototype
 *   Node.prototype.__proto__              === EventTarget.prototype
 *   EventTarget.prototype.__proto__       === Object.prototype
 *
 * Also verifies Object.prototype.toString.call on instances returns
 * "[object HTMLCanvasElement]" etc., and instanceof chains match.
 */

import { exit } from "node:process";
import { evalInSteer } from "../_shared/steer-probe.mts";

const PROBE_BODY = `
  const results = [];
  const check = (name, pass, note) => results.push({ name, pass, note: note ?? "" });
  const chain = (from, expected) => {
    const list = [];
    let cur = from;
    while (cur) {
      list.push(cur);
      cur = Object.getPrototypeOf(cur);
    }
    return expected.every((proto, idx) => list[idx + 1] === proto);
  };

  // HTMLCanvasElement → HTMLElement → Element → Node → EventTarget → Object
  check("canvas-proto-chain",
    chain(HTMLCanvasElement.prototype, [
      HTMLElement.prototype,
      Element.prototype,
      Node.prototype,
      EventTarget.prototype,
      Object.prototype,
    ]));

  check("div-proto-chain",
    chain(HTMLDivElement.prototype, [
      HTMLElement.prototype,
      Element.prototype,
      Node.prototype,
      EventTarget.prototype,
      Object.prototype,
    ]));

  check("image-proto-chain",
    chain(HTMLImageElement.prototype, [
      HTMLElement.prototype,
      Element.prototype,
      Node.prototype,
      EventTarget.prototype,
      Object.prototype,
    ]));

  // Symbol.toStringTag via Object.prototype.toString.call
  const canvas = document.createElement("canvas");
  const div = document.createElement("div");
  const img = document.createElement("img");
  check("canvas-toString-tag", Object.prototype.toString.call(canvas) === "[object HTMLCanvasElement]", Object.prototype.toString.call(canvas));
  check("div-toString-tag", Object.prototype.toString.call(div) === "[object HTMLDivElement]", Object.prototype.toString.call(div));
  check("img-toString-tag", Object.prototype.toString.call(img) === "[object HTMLImageElement]", Object.prototype.toString.call(img));

  // instanceof
  check("canvas-instanceof-HTMLCanvasElement", canvas instanceof HTMLCanvasElement);
  check("canvas-instanceof-HTMLElement", canvas instanceof HTMLElement);
  check("canvas-instanceof-Element", canvas instanceof Element);
  check("canvas-instanceof-Node", canvas instanceof Node);
  check("canvas-instanceof-EventTarget", canvas instanceof EventTarget);

  // constructor identity
  check("canvas-constructor-HTMLCanvasElement", canvas.constructor === HTMLCanvasElement);
  check("div-constructor-HTMLDivElement", div.constructor === HTMLDivElement);

  return results;
`;

async function main(): Promise<void> {
  const results = await evalInSteer<{ name: string; pass: boolean; note: string }[]>({
    label: "prototype-chain",
    body: PROBE_BODY,
    timeoutMs: 20_000,
  });
  let failed = 0;
  console.log("Prototype chain invariants:");
  for (const r of results ?? []) {
    console.log(`  [${r.pass ? "OK  " : "FAIL"}] ${r.name}${r.note ? ` — ${r.note}` : ""}`);
    if (!r.pass) failed += 1;
  }
  if (failed > 0) {
    console.log(`\n${failed} invariant(s) failed.`);
    exit(1);
  }
  console.log("\nAll prototype chain invariants hold.");
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
