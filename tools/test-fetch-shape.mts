import { evalInSteer, evalInChrome } from "./fidelity/_shared/steer-probe.mts";

const body = String.raw`
  const fns = [
    ["fetch", window.fetch],
    ["alert", window.alert],
    ["prompt", window.prompt],
    ["setTimeout", window.setTimeout],
    ["atob", window.atob],
    ["btoa", window.btoa],
    ["URL", window.URL],
    ["XMLHttpRequest", window.XMLHttpRequest],
    ["Event", window.Event],
  ];
  const result = {};
  for (const [name, fn] of fns) {
    if (!fn) { result[name] = "missing"; continue; }
    result[name + ".ownKeys"] = Object.getOwnPropertyNames(fn);
    result[name + ".hasPrototype"] = "prototype" in fn;
    result[name + ".ownHasPrototype"] = Object.prototype.hasOwnProperty.call(fn, "prototype");
    result[name + ".protoType"] = typeof fn.prototype;
  }
  return result;
`;

const steer = await evalInSteer({ body, label: "fetch-shape", timeoutMs: 30_000 });
const chrome = await evalInChrome({ body, timeoutMs: 45_000 });
for (const key of Object.keys(steer)) {
  const c = JSON.stringify(chrome[key]);
  const s = JSON.stringify(steer[key]);
  if (c !== s) {
    console.log(`DIFF ${key}:`);
    console.log(`  Chrome: ${c}`);
    console.log(`  Steer:  ${s}`);
  }
}
process.exit(0);
