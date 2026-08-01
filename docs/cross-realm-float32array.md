# Cross-Realm `Float32Array` Identity Bug

## Symptom

`AudioBuffer.getChannelData()` returns something that is numerically correct and branded like a typed array, but page-realm identity checks still fail.

Minimal page-realm reproducer:

```js
const ctx = new OfflineAudioContext(2, 1024, 44100);
const buf = ctx.createBuffer(2, 1024, 44100);
const data = buf.getChannelData(0);

({
  tag: Object.prototype.toString.call(data),
  isArray: Array.isArray(data),
  instanceofFloat32: data instanceof Float32Array,
  ctorEq: data.constructor === Float32Array,
  ctorName: data.constructor.name,
  bytesPerElement: data.BYTES_PER_ELEMENT,
  subarrayType: typeof data.subarray,
  subarrayInstanceof: data.subarray(0, 10) instanceof Float32Array,
  bufferTag: Object.prototype.toString.call(data.buffer),
});
```

Current Steer result:

```json
{
  "tag": "[object Float32Array]",
  "isArray": false,
  "instanceofFloat32": false,
  "ctorEq": false,
  "ctorName": "SteerFloat32Array",
  "bytesPerElement": 4,
  "subarrayType": "function",
  "subarrayInstanceof": false,
  "bufferTag": "[object ArrayBuffer]"
}
```

Chrome 146 on the same machine returns the same shape, except:

```json
{
  "instanceofFloat32": true,
  "ctorEq": true,
  "ctorName": "Float32Array",
  "subarrayInstanceof": true
}
```

## Attempts Already Tried

These were tried in `src/fingerprint/audio-engine.ts` and did not fix page-realm identity:

1. Returning native-addon `Float32Array` values directly.
Result:
Numeric data arrived corrupted across the Steer realm boundary, with values looking like raw bytes rather than decoded `float32` samples.

2. Cloning host samples into ordinary arrays and then rebuilding typed arrays in the page realm.
Result:
This fixed sample values, but `instanceof Float32Array` still failed once the values crossed the host/page bridge.

3. Creating arrays via `window.eval('new Float32Array(...)')` and related page-created constructors.
Result:
The objects looked correct and sometimes preserved numeric content, but identity still broke after wrapping.

4. Proxy-based constructor patching (`ProxyFloat32Array`, `Symbol.hasInstance`, replacing `globalThis.Float32Array`).
Result:
The patch did not take effect for the page checks that matter. Debug probes showed the custom `hasInstance` path was not what `instanceof` ended up using in Steer's wrapped realm objects.

5. Returning proxy-wrapped typed arrays with `Float32Array.prototype`.
Result:
Branding improved (`[object Float32Array]`, `BYTES_PER_ELEMENT`, `subarray`, `buffer`), but `instanceof` still failed.

6. Returning a page-created typed array target and layering Steer wrappers over it.
Result:
This improved data correctness, but constructor identity still came back as `SteerFloat32Array` in the page and `instanceof` remained false.

## Diagnosis

The likely root cause is in the host-to-realm bridge, not in the audio layer itself.

The most suspicious path is `cloneBinaryToRealm` in [src/renderer/engine.ts](src/renderer/engine.ts:6046), especially the `ArrayBuffer.isView(value)` branch at lines 6050-6059. That code reconstructs a realm typed array by constructor name:

```ts
const ctor = realmGlobal[ctorName] ?? realmGlobal.Uint8Array;
return new ctor(Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
```

Then `wrapHostValue` in [src/renderer/engine.ts](src/renderer/engine.ts:6064) caches or re-wraps host objects. The relevant areas are:

1. The early binary clone handoff at lines 6071-6074.
2. The `"constructor"` special case at lines 6098-6115.
3. The `Symbol.hasInstance` handling at lines 6127-6136.
4. The proxy `getPrototypeOf` trap at lines 6195-6201.

Best current theory:

- The page receives a typed-array-looking object whose prototype/brand is close enough for `Object.prototype.toString.call(...)` to say `[object Float32Array]`.
- But the constructor object and/or prototype chain used by page-realm `instanceof` is not the same one returned by the wrapped `window.Float32Array`.
- That mismatch shows up as:
  - `data instanceof Float32Array === false`
  - `data.constructor === Float32Array === false`
  - `data.constructor.name === "SteerFloat32Array"`
  - `data.subarray(... ) instanceof Float32Array === false`

In other words, the bridge is getting the shape mostly right, but not the constructor identity that `instanceof` and constructor equality depend on.

## Reproduction For The Next Agent

Any page-realm probe that evaluates the snippet above should reproduce the bug reliably.

If a smaller repro is useful:

```js
const ctx = new OfflineAudioContext(1, 16, 44100);
const buf = ctx.createBuffer(1, 16, 44100);
const data = buf.getChannelData(0);
data instanceof Float32Array;
```

Expected in Chrome:

```js
true
```

Current Steer result:

```js
false
```

## Expected Fix Location

The fix should land in [src/renderer/engine.ts](src/renderer/engine.ts), not in the audio wrappers.

Most likely places to investigate:

1. `cloneBinaryToRealm` at lines 6046-6059.
Potential issue:
The typed-array reconstruction may be creating an object that later gets associated with the wrong constructor identity.

2. `wrapHostValue` at lines 6064-6205.
Potential issue:
The constructor/prototype special cases may be returning a wrapped constructor object that is not the same identity used by the binary clone path.

3. The proxy `getPrototypeOf` trap at lines 6195-6201.
Potential issue:
Returning the raw host prototype may preserve some strict-equality checks while still breaking realm-local `instanceof` behavior.

4. Any typed-array-specific path in `wrapHostValue` / `unwrapRealmValue` that interacts with `hostToRealm` / `realmToHost` caching.
Potential issue:
The clone may be right, but later cache lookups or constructor wrapping may swap it onto the wrong identity surface.

The audio subsystem should be treated as the reproducer only. The real fix belongs in the realm bridge.

## Round 5 Claim Verification

The Detector Agent's Round 5 summary claimed that the `cloneBinaryToRealm` fix had shipped and that generic typed-array identity was verified. The current harness does not support that claim.

Current command:

```bash
npx tsx tools/fidelity/audio-identity.mts
```

Current output:

```text
[audio-identity] differences
  FAIL: buf.getChannelData(0) instanceof Float32Array
    Chrome: true
    Steer:  false
  FAIL: buf.getChannelData(0).constructor === Float32Array
    Chrome: true
    Steer:  false
  FAIL: buf.getChannelData(0).constructor.name
    Chrome: "Float32Array"
    Steer:  "SteerFloat32Array"
  FAIL: buf.getChannelData(0).subarray(0, 10) instanceof Float32Array
    Chrome: true
    Steer:  false
```

That means one of two things is true:

1. The realm fix is incomplete.
2. The harness is still exercising an unfixed bridge path.

Either way, the shipping claim is not verified by the current acceptance test. The Detector Agent should re-run `tools/fidelity/audio-identity.mts` against the current tree and either:

1. finish the remaining typed-array bridge work in [src/renderer/engine.ts](src/renderer/engine.ts), or
2. explain why the current harness is not traversing the supposedly fixed path.
