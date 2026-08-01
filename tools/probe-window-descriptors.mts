/**
 * Inspect happy-dom window's descriptors for reactive properties.
 */
import { GlobalWindow } from "happy-dom";

const window: any = new GlobalWindow({ url: "https://x.local/" });

const propsToCheck = [
  "length", "scrollX", "scrollY", "pageXOffset", "pageYOffset",
  "innerWidth", "innerHeight", "outerWidth", "outerHeight",
  "frames", "self", "parent", "top",
];

console.log("=== Own descriptors ===");
for (const p of propsToCheck) {
  const desc = Object.getOwnPropertyDescriptor(window, p);
  if (desc) {
    const kind = desc.get || desc.set ? "accessor" : "data";
    console.log(`${p}: ${kind}`, JSON.stringify({
      value: desc.value,
      hasGet: !!desc.get,
      hasSet: !!desc.set,
      configurable: desc.configurable,
      enumerable: desc.enumerable,
    }));
  } else {
    console.log(`${p}: not own`);
  }
}

console.log("\n=== Prototype chain ===");
let proto = Object.getPrototypeOf(window);
let depth = 0;
while (proto && depth < 5) {
  console.log(`-- proto depth ${depth}: ${proto.constructor?.name ?? "?"} --`);
  for (const p of propsToCheck) {
    const desc = Object.getOwnPropertyDescriptor(proto, p);
    if (desc) {
      const kind = desc.get || desc.set ? "accessor" : "data";
      console.log(`  ${p}: ${kind}`);
    }
  }
  proto = Object.getPrototypeOf(proto);
  depth++;
}

console.log("\n=== Reflect.ownKeys(window) length-related ===");
const allKeys = Reflect.ownKeys(window);
console.log("Total own keys:", allKeys.length);
console.log("Has 'length'?", allKeys.includes("length"));
console.log("Has 'frames'?", allKeys.includes("frames"));
console.log("Has 'scrollY'?", allKeys.includes("scrollY"));
