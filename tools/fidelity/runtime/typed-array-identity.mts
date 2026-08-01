import { evalInChrome, evalInSteer } from "../_shared/steer-probe.mts";

const probeBody = String.raw`
  const checks = {};
  const types = [
    ["Int8Array", Int8Array],
    ["Uint8Array", Uint8Array],
    ["Uint8ClampedArray", Uint8ClampedArray],
    ["Int16Array", Int16Array],
    ["Uint16Array", Uint16Array],
    ["Int32Array", Int32Array],
    ["Uint32Array", Uint32Array],
    ["Float32Array", Float32Array],
    ["Float64Array", Float64Array],
    ["BigInt64Array", BigInt64Array],
    ["BigUint64Array", BigUint64Array],
  ];
  for (const [name, Ctor] of types) {
    const arr = new Ctor(4);
    checks[name + " instanceof self"] = arr instanceof Ctor;
    checks[name + ".constructor === self"] = arr.constructor === Ctor;
    checks[name + ".constructor.name"] = arr.constructor.name;
    checks[name + " toStringTag"] = Object.prototype.toString.call(arr);
    checks[name + " subarray instanceof self"] = arr.subarray(0, 2) instanceof Ctor;
    checks[name + ".buffer instanceof ArrayBuffer"] = arr.buffer instanceof ArrayBuffer;
  }
  // DataView
  const dvBuf = new ArrayBuffer(8);
  const dv = new DataView(dvBuf);
  checks["DataView instanceof DataView"] = dv instanceof DataView;
  checks["DataView.constructor === DataView"] = dv.constructor === DataView;
  checks["DataView.constructor.name"] = dv.constructor.name;
  checks["DataView toStringTag"] = Object.prototype.toString.call(dv);

  // WebGL readPixels
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (gl) {
      const pixels = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      checks["readPixels pixels instanceof Uint8Array"] = pixels instanceof Uint8Array;
      checks["readPixels pixels.constructor === Uint8Array"] = pixels.constructor === Uint8Array;
      checks["readPixels pixels.constructor.name"] = pixels.constructor.name;
    } else {
      checks["webgl context available"] = false;
    }
  } catch (err) {
    checks["webgl error"] = String(err && err.message ? err.message : err);
  }

  // ImageData
  try {
    const c2 = document.createElement("canvas");
    c2.width = 1; c2.height = 1;
    const ctx = c2.getContext("2d");
    if (ctx) {
      const img = ctx.getImageData(0, 0, 1, 1);
      checks["ImageData.data instanceof Uint8ClampedArray"] = img.data instanceof Uint8ClampedArray;
      checks["ImageData.data.constructor === Uint8ClampedArray"] = img.data.constructor === Uint8ClampedArray;
      checks["ImageData.data.constructor.name"] = img.data.constructor.name;
    } else {
      checks["canvas 2d context available"] = false;
    }
  } catch (err) {
    checks["canvas 2d error"] = String(err && err.message ? err.message : err);
  }

  // crypto.getRandomValues
  try {
    const r = crypto.getRandomValues(new Uint8Array(16));
    checks["crypto.getRandomValues instanceof Uint8Array"] = r instanceof Uint8Array;
    checks["crypto.getRandomValues.constructor === Uint8Array"] = r.constructor === Uint8Array;
  } catch (err) {
    checks["crypto.getRandomValues error"] = String(err && err.message ? err.message : err);
  }

  return checks;
`;

async function main(): Promise<void> {
  const chrome = await evalInChrome<Record<string, unknown>>({ body: probeBody, timeoutMs: 45_000 });
  const steer = await evalInSteer<Record<string, unknown>>({
    body: probeBody,
    label: "typed-array-identity",
    timeoutMs: 45_000,
  });

  const keys = new Set([...Object.keys(chrome), ...Object.keys(steer)]);
  const mismatches: Array<{ key: string; chrome: unknown; steer: unknown }> = [];
  for (const key of [...keys].sort()) {
    if (!Object.is(chrome[key], steer[key])) {
      mismatches.push({ key, chrome: chrome[key], steer: steer[key] });
    }
  }

  if (mismatches.length === 0) {
    console.log(`[typed-array-identity] exact (${keys.size} checks)`);
    return;
  }
  console.log(`[typed-array-identity] ${mismatches.length}/${keys.size} mismatches`);
  for (const m of mismatches) {
    console.log(`  FAIL: ${m.key}`);
    console.log(`    Chrome: ${JSON.stringify(m.chrome)}`);
    console.log(`    Steer:  ${JSON.stringify(m.steer)}`);
  }
  process.exitCode = 1;
}

await main();
