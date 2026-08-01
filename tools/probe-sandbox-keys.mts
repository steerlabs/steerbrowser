/**
 * Run buildWindowScope-equivalent and check what gets installed on sandbox.
 */
import * as VM from "node:vm";
import { GlobalWindow } from "happy-dom";

const window: any = new GlobalWindow({ url: "https://x.local/" });

console.log("Reflect.ownKeys(window) length-related:");
console.log("- has 'length':", Reflect.ownKeys(window).includes("length"));
console.log("- has 'frames':", Reflect.ownKeys(window).includes("frames"));
console.log("- has 'scrollY':", Reflect.ownKeys(window).includes("scrollY"));

// Simulate the install path for length
const sandbox: any = {};
VM.createContext(sandbox);

const desc = Reflect.getOwnPropertyDescriptor(window, "length");
console.log("\ngetOwnPropertyDescriptor(host, 'length'):", desc);

const current = window.length;
console.log("window.length (via prototype walk):", current, typeof current);
