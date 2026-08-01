/**
 * Trace circular module evaluation.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { createServer } from "node:http";

(globalThis as any).__DEBUG_MODULES = true;
const profile = selectProfile(0);

const server = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (path === "/entry.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(`
      import { childValue, childSeesEntry } from "${baseUrl}/child.js";
      export const entryValue = "entry-ready";
      window.__circularModule = {
        childValue,
        entryValue,
        childSeesEntry: childSeesEntry(),
        url: import.meta.url
      };
    `);
    return;
  }
  if (path === "/child.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(`
      import { entryValue } from "${baseUrl}/entry.js";
      export const childValue = "child-ready";
      export function childSeesEntry() {
        return entryValue;
      }
    `);
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><body><script type="module" src="${baseUrl}/entry.js"></script></body></html>`,
  url: `${baseUrl}/index.html`,
  profile,
  timeout: 5000,
});

const result = await runtime.render({
  scriptTimeout: 0,
  evaluation: {
    expression: `return { mod: window.__circularModule, warnings: window.__steerScriptWarnings };`,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
await runtime.close();
server.close();
