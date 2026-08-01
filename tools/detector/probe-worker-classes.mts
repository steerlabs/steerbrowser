#!/usr/bin/env tsx
import { PageRuntime } from "../../src/renderer/engine.js";
import { selectProfile } from "../../src/fingerprint/profiles.js";

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: `<!doctype html><html><body></body></html>`,
    url: "https://example.com/",
    profile: selectProfile(2),
    captureNetwork: false,
  });
  const res = await runtime.render({
    scriptTimeout: 0,
    skipExtraction: true,
    evaluation: {
      expression: `
        const names = ['NavigatorUAData','Worker','Crypto','SubtleCrypto','FormData','URLPattern',
          'PerformanceObserver','Performance','CompressionStream','DecompressionStream',
          'ReadableStream','WritableStream','TransformStream','WebTransport'];
        const out = {};
        for (const n of names) out[n] = typeof globalThis[n];
        return out;
      `,
    },
  });
  console.log(JSON.stringify((res as any).evaluationResult, null, 2));
} finally {
  await runtime.close();
}
