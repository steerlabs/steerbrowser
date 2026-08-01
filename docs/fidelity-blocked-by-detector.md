# Fidelity Blocked By Detector

## Native Replay Backend Blocker

Command:

```bash
STEER_CANVAS_2D_BACKEND=native npx tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147
```

Observed result:

- Steer replay fails during page load before any worker results are emitted.
- Error surfaced by the harness:

```text
load: reparentLocationMembersToInstance is not defined
```

Notes:

- `reparentLocationMembersToInstance` is referenced from [src/fingerprint/facade.ts](src/fingerprint/facade.ts:81), which is explicitly in Detector’s lane for this round.
- Because the replay worker’s default `auto` path still runs without this failure while the forced native path does not, we still cannot validate the pure native backend end-to-end through the primary oracle.
- The default `auto` replay path is now consuming native-renderer changes indirectly through the Skia-native bridge in the canvas layer, which is why the primary task-2 hash moved even though forced-native replay is still blocked.
- Any direct fix to this load failure appears to require touching Detector-lane code or its initialization order, which is outside the allowed edit surface for this round.

Workaround status:

- Primitive harnesses now evaluate Steer directly through the renderer backend modules, so primitive isolation does not depend on Detector-lane runtime setup.
- The primary task-2 oracle currently advances via equivalent parity work on the default auto/Skia backend plus the Skia-native bridge.
- A full forced-native replay still needs a Detector-lane fix to allow `STEER_CANVAS_2D_BACKEND=native`.
