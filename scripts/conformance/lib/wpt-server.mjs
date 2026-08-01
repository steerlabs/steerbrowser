import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  encodeCorpusUrlPath,
  pathInside,
  requiredCorpusFiles,
  wptGeneratedPath,
} from "./core.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

const CAPTURE_REPORT = `
(() => {
  const testStatusName = (status) => ({ 0: "PASS", 1: "FAIL", 2: "TIMEOUT", 3: "ERROR", 4: "FAIL" })[status] || "ERROR";
  const harnessStatusName = (status) => ({ 0: "PASS", 1: "ERROR", 2: "TIMEOUT" })[status] || "ERROR";
  globalThis.__steerWptResult = { complete: false };
  add_completion_callback((tests, harnessStatus) => {
    globalThis.__steerWptResult = {
      complete: true,
      harness: {
        status: harnessStatusName(harnessStatus.status),
        message: harnessStatus.message || "",
        stack: harnessStatus.stack || ""
      },
      tests: tests.map((test) => ({
        name: test.name,
        status: testStatusName(test.status),
        message: test.message || "",
        stack: test.stack || ""
      }))
    };
  });
})();
`;

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function wrapperHtml(test) {
  const dependencyScripts = (test.scripts ?? [])
    .map((dependency) => `<script src="/${escapeHtml(encodeCorpusUrlPath(dependency))}"></script>`)
    .join("\n");
  return `<!doctype html>
<meta charset="utf-8">
<title>Steer WPT wrapper: ${escapeHtml(test.path)}</title>
<script src="/resources/testharness.js"></script>
<script src="/resources/testharnessreport.js"></script>
${dependencyScripts}
<script src="/${escapeHtml(encodeCorpusUrlPath(test.path))}"></script>
`;
}

function substituteWpt(text, url, port) {
  return text
    .replaceAll("{{host}}", `127.0.0.1:${port}`)
    .replaceAll("{{hostname}}", "127.0.0.1")
    .replaceAll("{{ports[http][0]}}", String(port))
    .replace(/\{\{GET\[([^\]]+)\]\}\}/g, (_match, key) => url.searchParams.get(key) ?? "");
}

async function responseHeaders(root, corpusPath, allowed, url, port) {
  const candidates = [`${corpusPath}.headers`];
  if (corpusPath.includes(".sub.")) candidates.unshift(`${corpusPath}.sub.headers`);
  const headers = {};
  for (const candidatePath of candidates) {
    if (!allowed.has(candidatePath)) continue;
    const candidate = pathInside(root, candidatePath);
    if (!existsSync(candidate)) continue;
    const source = substituteWpt(await readFile(candidate, "utf8"), url, port);
    for (const line of source.replace(/\r\n/g, "\n").split("\n")) {
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      const colon = line.indexOf(":");
      if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
    break;
  }
  return headers;
}

export function createWptHandler(root, manifest, portRef) {
  const allowed = new Set(requiredCorpusFiles(manifest));
  const generatedTests = new Map();
  for (const test of manifest.tests) {
    if (!["any", "window"].includes(test.kind)) continue;
    const generated = wptGeneratedPath(test);
    if (generatedTests.has(generated)) throw new Error(`duplicate generated WPT URL: ${generated}`);
    if (allowed.has(generated)) throw new Error(`generated WPT URL collides with a corpus resource: ${generated}`);
    generatedTests.set(generated, test);
  }
  return async (request, response) => {
    const port = portRef();
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (url.pathname === "/resources/testharnessreport.js") {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(CAPTURE_REPORT);
      return;
    }
    let requestedPath;
    try {
      requestedPath = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      response.end("invalid encoded WPT path");
      return;
    }
    if (generatedTests.has(requestedPath)) {
      const test = generatedTests.get(requestedPath);
      if (!test) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("unknown generated WPT wrapper");
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(wrapperHtml(test));
      return;
    }

    let corpusPath;
    try {
      corpusPath = requestedPath;
      if (!allowed.has(corpusPath)) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end(`undeclared WPT resource: ${corpusPath}`);
        return;
      }
      const file = pathInside(root, corpusPath);
      if (!existsSync(file)) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end(`missing pinned WPT file: ${corpusPath}`);
        return;
      }
      const headers = await responseHeaders(root, corpusPath, allowed, url, port);
      const contentType = headers["Content-Type"] ?? headers["content-type"] ?? MIME[extname(file)] ?? "application/octet-stream";
      let body = await readFile(file);
      if (corpusPath.includes(".sub.")) {
        body = Buffer.from(substituteWpt(body.toString("utf8"), url, port));
      }
      response.writeHead(200, { ...headers, "content-type": contentType });
      response.end(body);
    } catch (error) {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      response.end(`invalid WPT request: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}
