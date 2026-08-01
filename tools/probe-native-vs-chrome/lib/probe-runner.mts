import {
  evaluate,
  observe,
  extract,
  getCookies,
  getNetworkLog,
  type NativeSession,
} from "./native-runner.mts";
import { getPath } from "./path.mts";
import type { Probe } from "./types.mts";

/** Source-aware native probe collection. */
export async function collectNativeProbe(session: NativeSession, probe: Probe): Promise<{ value: unknown; ms: number }> {
  const source = probe.source ?? "evaluate";
  const start = Date.now();

  try {
    if (source === "evaluate") {
      if (!probe.expression) throw new Error("evaluate probe missing expression");
      const value = await evaluate(session, probe.expression);
      return { value, ms: Date.now() - start };
    }
    if (source === "observation") {
      const obs = await observe(session);
      return { value: getPath(obs, probe.nativePath), ms: Date.now() - start };
    }
    if (source === "extraction") {
      const obs = await extract(session);
      return { value: getPath(obs, probe.nativePath), ms: Date.now() - start };
    }
    if (source === "shape") {
      // shape probes get the raw native value at nativePath via observation
      const obs = await observe(session);
      return { value: getPath(obs, probe.nativePath), ms: Date.now() - start };
    }
    if (source === "cookies") {
      const cookies = await getCookies(session);
      let filtered = cookies;
      if (probe.networkUrlMatch) {
        filtered = cookies.filter((c) => c.includes(probe.networkUrlMatch ?? ""));
      }
      return { value: filtered.slice().sort(), ms: Date.now() - start };
    }
    if (source === "network") {
      const log = await getNetworkLog(session);
      const entries = (log as { entries?: unknown[] })?.entries ?? [];
      let filtered = entries;
      if (probe.networkUrlMatch) {
        filtered = (entries as Array<{ url?: string }>).filter((e) =>
          (e.url ?? "").includes(probe.networkUrlMatch ?? ""),
        );
      }
      const value = probe.nativePath ? getPath(filtered, probe.nativePath) : filtered.length;
      return { value, ms: Date.now() - start };
    }
    throw new Error(`unknown probe source: ${source}`);
  } catch (err) {
    return { value: { __error: (err as Error).message }, ms: Date.now() - start };
  }
}
