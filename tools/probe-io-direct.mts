/**
 * Direct probe: construct a PatchedIO instance via the host (no VM
 * boundary) to confirm whether _refresh is on the prototype.
 */
import { GlobalWindow } from "happy-dom";
import { applyLayoutPatches } from "../src/renderer/layout.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();
const window: any = new GlobalWindow({ url: "https://x.local/" });

applyLayoutPatches(window, profile);

console.log("window.IntersectionObserver.name =", window.IntersectionObserver?.name);
console.log("window.IntersectionObserver.prototype._refresh =", typeof window.IntersectionObserver?.prototype?._refresh);

const o = new window.IntersectionObserver(() => {});
console.log("instance _refresh =", typeof o._refresh);
console.log("instance.constructor.name =", o.constructor?.name);
console.log("Object.getPrototypeOf(o) === IO.prototype:", Object.getPrototypeOf(o) === window.IntersectionObserver.prototype);

// List prototype methods
const proto = Object.getPrototypeOf(o);
console.log("prototype own keys:", Object.getOwnPropertyNames(proto).join(","));
