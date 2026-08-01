import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";

export interface FixtureRoute {
  path: string;
  /** "text/html" by default. */
  contentType?: string;
  /** Body string. Functions are called with the request URL for query-aware fixtures. */
  body: string | ((url: URL) => string);
  /** Extra response headers (e.g., Set-Cookie). */
  headers?: Record<string, string>;
  /** Status code (default 200). */
  status?: number;
  /** Synthetic delay before responding, ms. */
  delayMs?: number;
}

export interface FixturesServerHandle {
  baseUrl: string;
  port: number;
  url(path: string): string;
  stop(): Promise<void>;
}

/**
 * Tiny in-process HTTP server for hermetic fixtures. Handles GET only.
 * Each fixture is a path → body. Bodies may be strings or functions of the request URL.
 */
export async function startFixtures(routes: FixtureRoute[]): Promise<FixturesServerHandle> {
  const map = new Map<string, FixtureRoute>();
  for (const r of routes) map.set(r.path, r);

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = map.get(url.pathname);
    const respond = () => {
      if (!route) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      const body = typeof route.body === "function" ? route.body(url) : route.body;
      res.writeHead(route.status ?? 200, {
        "content-type": route.contentType ?? "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...(route.headers ?? {}),
      });
      res.end(body);
    };
    if (route?.delayMs) setTimeout(respond, route.delayMs);
    else respond();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    port: addr.port,
    url(path: string) {
      return `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    },
    async stop() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
