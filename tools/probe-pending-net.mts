/**
 * Probe pending network counter across two renders.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import * as http from "node:http";

const profile = getDefaultProfile();

// Simple slow server
const server = http.createServer((req, res) => {
  setTimeout(() => {
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  }, 2000);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

const html = `<!DOCTYPE html><html><body>
<script>
  for (let i = 0; i < 12; i += 1) {
    fetch("${baseUrl}/slow?slot=" + i).catch(() => {});
  }
</script>
</body></html>`;

const runtime = new PageRuntime();
await runtime.load({ html, url: "https://x.local/", profile, timeout: 5000 });
await runtime.render({ scriptTimeout: 500 });

console.log("After first render, host counter:", (runtime as any).window?.__steerPendingNetworkRequests);

const result = await runtime.render({
  scriptTimeout: 750,
  evaluation: {
    expression: `
      return {
        pending: window.__steerPendingNetworkRequests,
        type: typeof window.__steerPendingNetworkRequests,
      };
    `,
  },
});

console.log("VM eval result:", JSON.stringify((result as any).evaluationResult));
console.log("Host counter after eval:", (runtime as any).window?.__steerPendingNetworkRequests);

await runtime.close();
server.close();
