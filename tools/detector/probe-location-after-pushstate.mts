#!/usr/bin/env tsx
import { PageRuntime } from "../../src/renderer/engine.js";
import { getProfileById, selectProfile } from "../../src/fingerprint/profiles.js";

const profile = getProfileById("mac-chrome-146-m5max") ?? selectProfile(2);
const runtime = new PageRuntime();
try {
  await runtime.load({
    html: `<!doctype html><html><body></body></html>`,
    url: "https://example.com/",
    profile,
    timeout: 10000,
    captureNetwork: false,
  });
  const res = await runtime.render({
    scriptTimeout: 2000,
    captureNetwork: false,
    skipExtraction: true,
    evaluation: {
      expression: `
        const before = { href: location.href, pathname: location.pathname };
        history.pushState(null, "", "/settings");
        const after = { href: location.href, pathname: location.pathname };
        const protoOwn = Object.getOwnPropertyNames(Object.getPrototypeOf(location));
        const instOwn = Object.getOwnPropertyNames(location);
        const descHref = Object.getOwnPropertyDescriptor(location, "href");
        const descPath = Object.getOwnPropertyDescriptor(location, "pathname");
        return {
          before, after,
          protoOwn: protoOwn.sort(),
          instOwn: instOwn.sort(),
          descHref: descHref ? { has: true, hasGet: typeof descHref.get, hasSet: typeof descHref.set } : null,
          descPath: descPath ? { has: true, hasGet: typeof descPath.get, hasSet: typeof descPath.set } : null,
        };
      `,
      timeout: 5000,
    },
  } as any);
  console.log(JSON.stringify((res as any).evaluationResult, null, 2));
} finally {
  await runtime.close();
}
