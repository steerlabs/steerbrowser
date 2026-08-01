/**
 * Probe a fresh vm.Context to see what own properties it has.
 */
import * as VM from "node:vm";

console.log("=== Plain VM.Context ===");
const ctx1 = VM.createContext({});
console.log(VM.runInContext(`
JSON.stringify({
  hasLength: "length" in this,
  ownLength: !!Object.getOwnPropertyDescriptor(this, "length"),
  desc: Object.getOwnPropertyDescriptor(this, "length"),
})
`, ctx1));

console.log("\n=== With proto set to facade ===");
const facadeProto = new Proxy(Object.create(null), {
  get(_target, prop) {
    if (prop === "length") return 999;
    return undefined;
  },
});
const sandbox: any = {};
const ctx2 = VM.createContext(sandbox);
const realmGlobal = VM.runInContext("globalThis", ctx2);
Object.setPrototypeOf(realmGlobal, facadeProto);
console.log(VM.runInContext(`
JSON.stringify({
  hasLength: "length" in this,
  ownLength: !!Object.getOwnPropertyDescriptor(this, "length"),
  desc: Object.getOwnPropertyDescriptor(this, "length"),
  hasOwnLengthOnSandbox: Object.prototype.hasOwnProperty.call(this, "length"),
  value: this.length,
})
`, ctx2));

console.log("\n=== Sandbox object directly ===");
console.log("sandbox.length=", sandbox.length);
console.log("Reflect.ownKeys length=", Reflect.ownKeys(sandbox).length);
console.log("has length own?", Reflect.ownKeys(sandbox).includes("length"));
