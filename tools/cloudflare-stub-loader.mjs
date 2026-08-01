/**
 * Node.js ESM loader hook that stubs out cloudflare:* imports.
 * These modules only exist in the Cloudflare Workers runtime.
 *
 * Usage:  node --import ./tools/cloudflare-stub-loader.mjs ...
 *   or:   node --loader ./tools/cloudflare-stub-loader.mjs ...
 */

const CLOUDFLARE_PREFIX = "cloudflare:";

export function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(CLOUDFLARE_PREFIX)) {
    return {
      shortCircuit: true,
      url: `cloudflare-stub://${specifier.slice(CLOUDFLARE_PREFIX.length)}`,
    };
  }
  return nextResolve(specifier, context);
}

export function load(url, context, nextLoad) {
  if (url.startsWith("cloudflare-stub://")) {
    const mod = url.slice("cloudflare-stub://".length);
    // Return a module that exports stub functions/objects
    let code;
    if (mod === "sockets") {
      code = `export function connect() { throw new Error("cloudflare:sockets not available outside Workers"); }`;
    } else if (mod === "workers") {
      code = `export class DurableObject { constructor() {} }`;
    } else {
      code = `export default {};`;
    }
    return {
      shortCircuit: true,
      format: "module",
      source: code,
    };
  }
  return nextLoad(url, context);
}
