import { evalInSteer } from "./fidelity/_shared/steer-probe.mts";

const body = String.raw`
  // Force creation of an AudioBuffer + getChannelData invocation
  const ctx = new OfflineAudioContext(2, 44100, 44100);
  const buf = ctx.createBuffer(2, 1024, 44100);
  const data = buf.getChannelData(0);
  return {
    "retrofitFired": globalThis.__steerTaRetrofitFired ?? "missing",
    "retrofitLast": globalThis.__steerTaRetrofitLast ?? "missing",
    "nameErr": globalThis.__steerTaRetrofitNameErr ?? "none",
    "hasInstanceErr": globalThis.__steerTaRetrofitHasInstanceErr ?? "none",
    "dataCtorName": data.constructor?.name,
    "dataInstanceofF32": data instanceof Float32Array,
    "globalF32Name": Float32Array.name,
    "globalF32StringTag": globalThis.Float32Array?.[Symbol.toStringTag] ?? null,
    "globalF32IsOriginal": Float32Array.toString().includes("native code"),
  };
`;

const result = await evalInSteer({ body, label: "retrofit-debug", timeoutMs: 45_000 });
console.log(JSON.stringify(result, null, 2));
process.exit(0);
