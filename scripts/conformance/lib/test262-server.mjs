import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  encodeCorpusUrlPath,
  pathInside,
  requiredCorpusFiles,
} from "./core.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export const TEST262_NEGATIVE_PHASE_GLOBAL = "__steerTest262NegativePhase";

function skipTrivia(source, from) {
  let cursor = from;
  let sawLineTerminator = false;
  while (cursor < source.length) {
    const char = source[cursor];
    if (/\s/.test(char)) {
      if (char === "\n" || char === "\r") sawLineTerminator = true;
      cursor += 1;
      continue;
    }
    if (source.startsWith("//", cursor)) {
      const end = source.indexOf("\n", cursor + 2);
      if (end < 0) return { cursor: source.length, sawLineTerminator: true };
      cursor = end + 1;
      sawLineTerminator = true;
      continue;
    }
    if (source.startsWith("/*", cursor)) {
      const end = source.indexOf("*/", cursor + 2);
      if (end < 0) return { cursor: source.length, sawLineTerminator };
      if (/[\r\n]/.test(source.slice(cursor, end + 2))) sawLineTerminator = true;
      cursor = end + 2;
      continue;
    }
    break;
  }
  return { cursor, sawLineTerminator };
}

function stringLiteralEnd(source, from) {
  const quote = source[from];
  if (quote !== '"' && quote !== "'") return null;
  let cursor = from + 1;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === quote) return cursor + 1;
    if (char === "\n" || char === "\r") return null;
    if (char === "\\") {
      cursor += source[cursor + 1] === "\r" && source[cursor + 2] === "\n" ? 3 : 2;
    } else {
      cursor += 1;
    }
  }
  return null;
}

/** Return a safe insertion point after an initial Script/Module Directive Prologue. */
export function directivePrologueEnd(source) {
  let cursor = skipTrivia(source, 0).cursor;
  let insertion = cursor;
  while (cursor < source.length) {
    const literalEnd = stringLiteralEnd(source, cursor);
    if (literalEnd === null) return insertion;
    const tail = skipTrivia(source, literalEnd);
    if (source[tail.cursor] === ";") {
      cursor = skipTrivia(source, tail.cursor + 1).cursor;
      insertion = cursor;
      continue;
    }
    const next = source[tail.cursor] ?? "";
    // A line terminator only ends a directive when the following token cannot
    // continue the string-literal expression. Test262 directives conventionally
    // use semicolons; this branch preserves the valid ASI form as well.
    if (tail.sawLineTerminator && !/^[([.?+\-*/%<>=&|^,`]/.test(next)) {
      cursor = tail.cursor;
      insertion = cursor;
      continue;
    }
    if (tail.cursor === source.length) return source.length;
    return insertion;
  }
  return insertion;
}

function insertRuntimePhaseMarker(source) {
  const insertion = directivePrologueEnd(source);
  const marker = `\nglobalThis[${JSON.stringify(TEST262_NEGATIVE_PHASE_GLOBAL)}] = "runtime";\n`;
  return `${source.slice(0, insertion)}${marker}${source.slice(insertion)}`;
}

export function instrumentClassicNegativeSource(source, variant) {
  const strictPrefix = variant === "strict" ? '"use strict";\n' : "";
  return insertRuntimePhaseMarker(`${strictPrefix}${source}`);
}

export function instrumentModuleNegativeSource(source) {
  return insertRuntimePhaseMarker(source);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function capturePrelude(testCase) {
  const negative = testCase.metadata.negative
    ? { phase: testCase.metadata.negative.phase, type: testCase.metadata.negative.type }
    : null;
  return `<script>
(() => {
  const expectedNegative = ${JSON.stringify(negative)};
  const phaseGlobal = ${JSON.stringify(TEST262_NEGATIVE_PHASE_GLOBAL)};
  globalThis[phaseGlobal] = "parse";
  const describe = (error) => {
    if (error === undefined || error === null || error === "") return "";
    if (typeof error === "object") return (error.name || "Error") + ": " + (error.message || String(error));
    return String(error);
  };
  globalThis.__steerTest262Result = { complete: false };
  globalThis.__steerTest262Finish = (error) => {
    if (globalThis.__steerTest262Result.complete) return;
    if (expectedNegative) {
      if (!error) {
        globalThis.__steerTest262Result = { complete: true, status: "FAIL", message: "Expected " + expectedNegative.type + " during " + expectedNegative.phase };
        return;
      }
      const actualType = error && error.name ? error.name : "Error";
      const actualPhase = globalThis[phaseGlobal] || "parse";
      globalThis.__steerTest262Result = actualType === expectedNegative.type && actualPhase === expectedNegative.phase
        ? { complete: true, status: "PASS", message: "" }
        : { complete: true, status: "FAIL", message: "Expected " + expectedNegative.type + " during " + expectedNegative.phase + ", got " + describe(error) + " during " + actualPhase };
      return;
    }
    globalThis.__steerTest262Result = error
      ? { complete: true, status: "FAIL", message: describe(error) }
      : { complete: true, status: "PASS", message: "" };
  };
  globalThis.print = (message) => {
    if (String(message) === "Test262:AsyncTestComplete") globalThis.__steerTest262Finish();
    else if (String(message).startsWith("Test262:AsyncTestFailure:")) globalThis.__steerTest262Finish(new Error(String(message)));
  };
  addEventListener("error", (event) => {
    globalThis.__steerTest262Finish(event.error || new Error(event.message || "script error"));
    event.preventDefault();
  });
  addEventListener("unhandledrejection", (event) => {
    globalThis.__steerTest262Finish(event.reason || new Error("unhandled rejection"));
    event.preventDefault();
  });
})();
</script>`;
}

function wrapperHtml(testCase) {
  const includes = testCase.entry.includes ?? [];
  const harness = ["sta.js", "assert.js", ...includes]
    .map((name) => `<script src="/${escapeHtml(encodeCorpusUrlPath(`harness/${name}`))}"></script>`)
    .join("\n");
  const async = testCase.metadata.flags.includes("async");
  const onload = async ? "" : "globalThis.__steerTest262Finish()";
  const onerror = "setTimeout(() => { if (!globalThis.__steerTest262Result.complete) globalThis.__steerTest262Finish(new Error('script load or parse error')); }, 0)";
  const source = testCase.variant === "module"
    ? `/${escapeHtml(encodeCorpusUrlPath(testCase.entry.path))}`
    : `/_steer/test262-source.js?test=${encodeURIComponent(testCase.entry.path)}&variant=${encodeURIComponent(testCase.variant)}`;
  let testScript;
  if (testCase.metadata.negative && testCase.variant === "module") {
    const moduleUrl = JSON.stringify(
      `/${encodeCorpusUrlPath(testCase.entry.path)}?__steer_test262_case=${encodeURIComponent(testCase.id)}`,
    ).replaceAll("<", "\\u003c");
    testScript = `<script type="module">import(${moduleUrl}).then(
      () => globalThis.__steerTest262Finish(),
      (error) => globalThis.__steerTest262Finish(error)
    );</script>`;
  } else if (testCase.metadata.negative) {
    const sourceLiteral = JSON.stringify(
      instrumentClassicNegativeSource(testCase.source, testCase.variant),
    ).replaceAll("<", "\\u003c");
    testScript = `<script>try {
      (0, eval)(${sourceLiteral});
      globalThis.__steerTest262Finish();
    } catch (error) {
      globalThis.__steerTest262Finish(error);
    }</script>`;
  } else {
    testScript = `<script ${testCase.variant === "module" ? 'type="module" ' : ""}src="${source}" onload="${escapeHtml(onload)}" onerror="${escapeHtml(onerror)}"></script>`;
  }
  return `<!doctype html>
<meta charset="utf-8">
<title>Steer Test262: ${escapeHtml(testCase.id)}</title>
${capturePrelude(testCase)}
${harness}
<script>
globalThis.$DONE = (error) => globalThis.__steerTest262Finish(error);
</script>
${testScript}
`;
}

export function createTest262Handler(root, testCases) {
  const manifest = { suite: "test262", tests: testCases.map((testCase) => testCase.entry) };
  const allowed = new Set(requiredCorpusFiles(manifest));
  const byId = new Map(testCases.map((testCase) => [testCase.id, testCase]));
  const bySourceVariant = new Map(testCases.map((testCase) => [`${testCase.entry.path}:${testCase.variant}`, testCase]));
  return async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/_steer/test262.html") {
      const testCase = byId.get(url.searchParams.get("case"));
      if (!testCase) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("unknown Test262 case");
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(wrapperHtml(testCase));
      return;
    }
    if (url.pathname === "/_steer/test262-source.js") {
      const path = url.searchParams.get("test");
      const variant = url.searchParams.get("variant");
      const testCase = bySourceVariant.get(`${path}:${variant}`);
      if (!testCase || !["sloppy", "strict"].includes(variant)) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("unknown Test262 source variant");
        return;
      }
      const source = await readFile(pathInside(root, testCase.entry.path), "utf8");
      const prefix = variant === "strict" ? '"use strict";\n' : "";
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(`${prefix}${source}\n//# sourceURL=${testCase.entry.path}?variant=${variant}\n`);
      return;
    }

    try {
      const corpusPath = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
      const negativeModuleCase = url.searchParams.get("__steer_test262_case");
      if (negativeModuleCase !== null) {
        const testCase = byId.get(negativeModuleCase);
        if (
          !testCase ||
          testCase.variant !== "module" ||
          !testCase.metadata.negative ||
          testCase.entry.path !== corpusPath
        ) {
          response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          response.end("unknown negative Test262 module case");
          return;
        }
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        response.end(instrumentModuleNegativeSource(testCase.source));
        return;
      }
      if (!allowed.has(corpusPath)) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end(`undeclared Test262 resource: ${corpusPath}`);
        return;
      }
      const file = pathInside(root, corpusPath);
      if (!existsSync(file)) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end(`missing pinned Test262 file: ${corpusPath}`);
        return;
      }
      response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      response.end(await readFile(file));
    } catch (error) {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      response.end(`invalid Test262 request: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}
