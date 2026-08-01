import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const stubUrl = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "_cf-workers-stub.mjs"),
).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    return { url: stubUrl, format: "module", shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
