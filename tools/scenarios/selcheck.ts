/**
 * Validate that engine-extracted selectors (what an agent receives) are stable
 * and valid: for each interactable/form/link selector, re-query it in the page
 * and confirm it resolves to exactly one element. Reports any selector that is
 * invalid CSS, resolves to 0 elements (stale/volatile), or is ambiguous.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2] ?? "https://react.dev/";
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  try {
    const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
    const inter = (res.interactables ?? []) as Array<{ selector?: string; tag?: string; role?: string }>;
    const selectors = inter.map((i) => i.selector).filter((s): s is string => !!s);
    const uniq = [...new Set(selectors)];
    console.log(`interactables=${inter.length} withSelector=${selectors.length} unique=${uniq.length}`);

    // Count volatile-looking selectors (raw React useId / colon ids).
    const volatile = uniq.filter((s) => /#[^ >]*\\?:/.test(s) || /:R[0-9a-z]+:/i.test(s) || /:r[0-9a-z]*:/.test(s));
    console.log(`volatile-id selectors: ${volatile.length}`);
    for (const s of volatile.slice(0, 8)) console.log("  VOLATILE", s);

    // Re-query each selector in the page; report invalid / zero / ambiguous.
    const CHECK = `
      const sels = ${JSON.stringify(uniq)};
      let invalid = 0, zero = 0, one = 0, many = 0;
      const bad = [];
      for (const s of sels) {
        try {
          const n = document.querySelectorAll(s).length;
          if (n === 0) { zero++; if (bad.length<8) bad.push(['ZERO', s]); }
          else if (n === 1) one++;
          else { many++; }
        } catch (e) { invalid++; if (bad.length<8) bad.push(['INVALID', s]); }
      }
      return JSON.stringify({ total: sels.length, invalid, zero, one, many, bad });
    `;
    const r = await rt.evaluate(CHECK, { includeObservation: false });
    console.log("requery:", r.value);
  } finally {
    await rt.close().catch(() => {});
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
