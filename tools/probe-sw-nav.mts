import * as http from "node:http";
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  console.log(`[server] ${req.method} ${url.pathname}`);
  if (url.pathname === "/sw-lifecycle.js") {
    const body = `
      self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
      self.addEventListener("fetch", (event) => {
        const url = new URL(event.request.url);
        if (event.request.mode === "navigate" && url.pathname === "/sw-controlled-page") {
          event.respondWith(new Response('<!doctype html><html><body data-shell="sw">Service Worker Shell</body></html>', { status: 200, headers: {"content-type": "text/html"} }));
          return;
        }
      });
    `;
    res.writeHead(200, { "content-type": "application/javascript" });
    res.end(body);
    return;
  }
  if (url.pathname === "/sw-controlled-page") {
    const body = "<!doctype html><html><body>Network Document</body></html>";
    res.writeHead(200, { "content-type": "text/html" });
    res.end(body);
    return;
  }
  res.writeHead(404).end();
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: `<!doctype html><html><body>sw-lifecycle</body></html>`,
    url: `${baseUrl}/destination`,
    profile: selectProfile(6),
  });
  const r1 = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `
        const reg = await navigator.serviceWorker.register("/sw-lifecycle.js");
        const ready = await navigator.serviceWorker.ready;
        return {
          registeredScope: reg.scope,
          readyScope: ready.scope,
          controller: navigator.serviceWorker.controller?.scriptURL ?? null,
        };
      `,
    },
  });
  console.log("[r1]", r1.evaluationResult);

  // Set STEER_TRACE_RUNTIME=1 for trace output
  process.env.STEER_TRACE_RUNTIME = "1";
  const r2 = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `
        const before = location.href;
        const desc = Object.getOwnPropertyDescriptor(location, "href");
        const setterSrc = desc?.set?.toString().slice(0, 200);
        location.href = "/sw-controlled-page";
        return { before, after: location.href, setterSrc };
      `,
    },
  });
  console.log("[r2]", r2.evaluationResult);
  console.log("[r2 text snippet]", (r2.text ?? "").slice(0, 200));

  const r3 = await runtime.render({ scriptTimeout: 0, evaluation: { expression: `return { href: location.href, body: document.body.outerHTML.slice(0, 200) };` } });
  console.log("[r3]", r3.evaluationResult);
} finally {
  await runtime.close();
  server.close();
}
