/**
 * Reproduce the cookie test failure.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { createServer } from "node:http";

const server = createServer((req, res) => {
  if (req.url === "/cookie-echo") {
    const cookieHeader = req.headers.cookie ?? "";
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(cookieHeader);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

const seededJar = new CookieJar();
const headers = new Headers();
headers.append("set-cookie", "server=present; Path=/; HttpOnly");
headers.append("set-cookie", "theme=light; Path=/");
seededJar.updateFromResponse(`${baseUrl}/cookie-page`, new Response("", { headers }));

console.log("[debug] jar after seed:");
console.log("  cookies:", seededJar.getCookies().map((c) => `${c.name}=${c.value} httpOnly=${c.httpOnly}`));
console.log("  header for cookie-echo:", seededJar.getCookieHeader(`${baseUrl}/cookie-echo`, { initiatorUrl: `${baseUrl}/cookie-page`, method: "GET", isTopLevelNavigation: false }));

const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><body>cookies</body></html>`,
  url: `${baseUrl}/cookie-page`,
  cookieJar: seededJar,
  profile: selectProfile(6),
});

console.log("[debug] jar after load:");
console.log("  cookies:", seededJar.getCookies().map((c) => `${c.name}=${c.value} httpOnly=${c.httpOnly}`));

const result = await runtime.render({
  evaluation: {
    expression: `
      document.cookie = "client=ready; Path=/; SameSite=Lax";
      const response = await fetch("${baseUrl}/cookie-echo", { credentials: "include" });
      return {
        visible: document.cookie,
        echoed: await response.text(),
      };
    `,
  },
  scriptTimeout: 0,
});

console.log("[debug] result:", JSON.stringify((result as any).evaluationResult, null, 2));
console.log("[debug] jar after eval:");
console.log("  cookies:", seededJar.getCookies().map((c) => `${c.name}=${c.value} httpOnly=${c.httpOnly}`));
console.log("  header for cookie-echo:", seededJar.getCookieHeader(`${baseUrl}/cookie-echo`, { initiatorUrl: `${baseUrl}/cookie-page`, method: "GET", isTopLevelNavigation: false }));

await runtime.close();
server.close();
