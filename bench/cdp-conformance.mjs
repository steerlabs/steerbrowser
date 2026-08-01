#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "./node_modules/playwright-core/index.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (!argument.startsWith("--")) continue;
  const [name, inline] = argument.split("=", 2);
  if (inline !== undefined) args.set(name, inline);
  else if (process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    args.set(name, process.argv[++index]);
  } else {
    args.set(name, true);
  }
}

const binary = resolve(String(args.get("--steer") || "../native/target/release/steer"));
const strict = args.has("--strict");
const timeoutMs = Number(args.get("--timeout-ms") || 10_000);
const report = { binary, checks: {}, failures: [] };
let steer;
let fixture;
let browser;
let page;
let downloadRoot;
let serverStderr = "";
const fixtureRequests = [];

function check(name, condition, detail) {
  report.checks[name] = { ok: Boolean(condition), detail };
  if (!condition) report.failures.push(name);
}

async function probe(name, operation) {
  try {
    const { ok, detail } = await operation();
    check(name, ok, detail);
  } catch (error) {
    check(name, false, error?.stack || String(error));
  }
}

function withTimeout(promise, label, timeout = timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeout} ms`)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

function onceEvent(emitter, eventName, predicate = () => true) {
  return new Promise((resolveEvent) => {
    const listener = (event) => {
      if (!predicate(event)) return;
      emitter.off(eventName, listener);
      resolveEvent(event);
    };
    emitter.on(eventName, listener);
  });
}

async function rawCdpRoundTrip(webSocketUrl, request) {
  const socket = new WebSocket(webSocketUrl);
  return withTimeout(
    new Promise((resolveResult, rejectResult) => {
      socket.addEventListener(
        "open",
        () => socket.send(JSON.stringify(request)),
        { once: true },
      );
      socket.addEventListener("message", (message) => {
        const payload = JSON.parse(String(message.data));
        if (payload.id !== request.id) return;
        socket.close();
        if (payload.error) rejectResult(new Error(payload.error.message));
        else resolveResult(payload.result);
      });
      socket.addEventListener(
        "error",
        () => rejectResult(new Error(`CDP WebSocket failed: ${webSocketUrl}`)),
        { once: true },
      );
    }),
    "raw page CDP round-trip",
  );
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`Steer Browser did not become ready: ${lastError || "health timeout"}`);
}

async function run() {
  fixture = createServer((request, response) => {
    fixtureRequests.push(request.url || "");
    if (request.url === "/async-data") {
      const body = Buffer.from('{"ok":true}');
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": body.length,
        "access-control-allow-origin": "*",
      });
      response.end(body);
      return;
    }
    if (request.url === "/download") {
      const body = Buffer.from("steer-cdp-download\u0000bytes");
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="fixture.bin"',
        "content-length": body.length,
      });
      response.end(body);
      return;
    }
    if (request.url === "/intercepted") {
      response.writeHead(500, { "content-type": "application/json" });
      response.end('{"source":"fixture"}');
      return;
    }
    if (request.url === "/set-cookie") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": [
          "server_visible=1; Path=/; SameSite=Lax",
          "server_secret=2; Path=/; HttpOnly; SameSite=Strict",
        ],
      });
      response.end("<!doctype html><title>Cookie Fixture</title><main>cookies</main>");
      return;
    }
    if (request.url === "/headers") {
      const body = Buffer.from(
        JSON.stringify({
          userAgent: request.headers["user-agent"] || "",
          testHeader: request.headers["x-steer-test"] || "",
        }),
      );
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": body.length,
        "access-control-allow-origin": "*",
      });
      response.end(body);
      return;
    }
    if (request.url?.startsWith("/history/")) {
      const marker = request.url.slice("/history/".length);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html><title>History ${marker}</title><main id="history">${marker}</main>`,
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Fixture</title><main>fixture</main>");
  });
  await new Promise((resolveListen) => fixture.listen(0, "127.0.0.1", resolveListen));
  const fixturePort = fixture.address().port;
  const steerPort = await freePort();
  const baseUrl = `http://127.0.0.1:${steerPort}`;
  steer = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", String(steerPort)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, STEER_SESSION_IDLE_TTL_SECS: "0" },
  });
  steer.stderr.on("data", (chunk) => {
    serverStderr += chunk.toString();
  });
  await waitForHealth(baseUrl);

  const version = await fetch(`${baseUrl}/json/version`).then((response) => response.json());
  check(
    "browser discovery endpoint",
    /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^/]+$/.test(
      version.webSocketDebuggerUrl || "",
    ),
    version.webSocketDebuggerUrl,
  );

  browser = await chromium.connectOverCDP(`ws://127.0.0.1:${steerPort}/cdp/ws`, {
    timeout: timeoutMs,
  });
  const context = browser.contexts()[0];
  page = await context.newPage();
  await withTimeout(
    page.setContent(
      `<!doctype html>
        <title>CDP Conformance</title>
        <button id="context" onclick="this.dataset.clicks = String(Number(this.dataset.clicks || 0) + 1)">context</button>
        <input id="text-input">
        <input id="check-input" type="checkbox">
        <select id="select-input"><option value="a">A</option><option value="b">B</option></select>
        <input id="file-input" type="file">
        <div id="shadow-host"></div>
        <main id="pdf">CDP PDF BODY</main>
        <iframe id="child-frame" srcdoc="<!doctype html><title>Child Realm</title><button id='child'>child realm</button>"></iframe>
        <script>
          const shadow = document.querySelector("#shadow-host").attachShadow({ mode: "open" });
          shadow.innerHTML = '<button id="shadow-button" onclick="this.dataset.clicked = \\'yes\\'">shadow</button>';
        </script>`,
    ),
    "page.setContent",
  );
  const first = await context.newCDPSession(page);
  const contentState = await first.send("Runtime.evaluate", {
    expression:
      "({ title: document.title, hasButton: !!document.querySelector('#context'), text: document.body.innerText })",
    returnByValue: true,
  });
  check(
    "setContent lifecycle",
    contentState.result.value?.title === "CDP Conformance" &&
      contentState.result.value?.hasButton === true,
    contentState.result.value,
  );

  await probe("Playwright locator and form workflow", async () => {
    await page.locator("#text-input").fill("agent text");
    await page.locator("#check-input").check();
    await page.locator("#select-input").selectOption("b");
    await page.locator("#context").click();
    await page.locator("#file-input").setInputFiles({
      name: "agent.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("agent upload bytes"),
    });
    const state = await page.evaluate(() => {
      const file = document.querySelector("#file-input").files?.[0];
      return {
        text: document.querySelector("#text-input").value,
        checked: document.querySelector("#check-input").checked,
        selected: document.querySelector("#select-input").value,
        clicks: document.querySelector("#context").dataset.clicks,
        file: file
          ? { name: file.name, type: file.type, size: file.size }
          : null,
      };
    });
    return {
      ok:
        state.text === "agent text" &&
        state.checked === true &&
        state.selected === "b" &&
        state.clicks === "1" &&
        state.file?.name === "agent.txt" &&
        state.file?.type === "text/plain" &&
        state.file?.size === 18,
      detail: state,
    };
  });

  await probe("Runtime object handles and properties", async () => {
    const handle = await page.evaluateHandle(() => ({
      answer: 42,
      nested: { works: true },
    }));
    const answer = await (await handle.getProperty("answer")).jsonValue();
    const nested = await (await handle.getProperty("nested")).jsonValue();
    await handle.dispose();
    return {
      ok: answer === 42 && nested?.works === true,
      detail: { answer, nested },
    };
  });

  await probe("open shadow DOM locator", async () => {
    const shadowButton = page.locator("#shadow-host").locator("#shadow-button");
    const resolution = await page.evaluate(() => ({
      helperType: typeof globalThis.__steerQueryDeepOpenShadow,
      helperId: globalThis.__steerQueryDeepOpenShadow?.(
        document,
        "#shadow-button",
      )?.id,
      documentHit: document.querySelector("#shadow-button")?.id ?? null,
    }));
    let clickError;
    try {
      await shadowButton.click();
    } catch (error) {
      clickError = error?.message || String(error);
    }
    const clicked = await shadowButton.getAttribute("data-clicked");
    return {
      ok: clicked === "yes" && !clickError,
      detail: { clicked, resolution, clickError },
    };
  });

  const childFrame = page.frames().find((frame) => frame !== page.mainFrame());
  const childRealm = childFrame
    ? await withTimeout(
        childFrame.evaluate(() => ({
          title: document.title,
          text: document.querySelector("#child")?.textContent,
          parentIsDistinct: window !== parent,
        })),
        "child frame realm",
      )
    : undefined;
  check(
    "child frame execution realm",
    childRealm?.title === "Child Realm" &&
      childRealm?.text === "child realm" &&
      childRealm?.parentIsDistinct === true,
    { frameCount: page.frames().length, value: childRealm },
  );

  await probe("click navigation projection", async () => {
    const navigationPage = await context.newPage();
    try {
      await navigationPage.setContent(
        `<a id="navigate" href="http://127.0.0.1:${fixturePort}/history/clicked">navigate</a>`,
      );
      await navigationPage.locator("#navigate").click();
      const runtime = await navigationPage.evaluate(() => ({
        url: document.URL,
        title: document.title,
        marker: document.querySelector("#history")?.textContent,
      }));
      return {
        ok:
          navigationPage.url() ===
            `http://127.0.0.1:${fixturePort}/history/clicked` &&
          runtime.url === `http://127.0.0.1:${fixturePort}/history/clicked` &&
          runtime.title === "History clicked" &&
          runtime.marker === "clicked",
        detail: { pageUrl: navigationPage.url(), runtime },
      };
    } finally {
      await navigationPage.close();
    }
  });

  await probe("Playwright exposed binding across navigation", async () => {
    const bindingPage = await context.newPage();
    try {
      const concurrentCalls = [];
      await bindingPage.exposeFunction("agentSum", (left, right) => left + right);
      await bindingPage.exposeFunction("agentQuad", async (value) => {
        concurrentCalls.push(value);
        await new Promise((resolveWait) =>
          setTimeout(resolveWait, value === 2 ? 20 : 5),
        );
        return value * 4;
      });
      await bindingPage.exposeFunction("agentReject", () => {
        throw new Error("host rejected 73");
      });
      const before = await bindingPage.evaluate(() => globalThis.agentSum(20, 22));
      const concurrent = await bindingPage.evaluate(() =>
        Promise.all([agentQuad(2), agentQuad(3)]),
      );
      const rejection = await bindingPage.evaluate(async () => {
        try {
          await agentReject();
          return { resolved: true };
        } catch (error) {
          return {
            resolved: false,
            name: error.name,
            message: error.message,
          };
        }
      });
      await bindingPage.goto(
        `http://127.0.0.1:${fixturePort}/history/binding`,
      );
      const after = await bindingPage.evaluate(() => globalThis.agentSum(40, 2));
      return {
        ok:
          before === 42 &&
          JSON.stringify(concurrent) === JSON.stringify([8, 12]) &&
          JSON.stringify(concurrentCalls) === JSON.stringify([2, 3]) &&
          rejection?.resolved === false &&
          rejection?.name === "Error" &&
          rejection?.message === "host rejected 73" &&
          after === 42,
        detail: {
          before,
          concurrent,
          concurrentCalls,
          rejection,
          after,
          url: bindingPage.url(),
        },
      };
    } finally {
      await bindingPage.close();
    }
  });

  const promptSeen = [];
  page.once("dialog", async (dialog) => {
    promptSeen.push({ type: dialog.type(), message: dialog.message() });
    await dialog.accept("agent response");
  });
  const promptResult = await withTimeout(
    page.evaluate(() => prompt("CDP prompt", "default response")),
    "prompt dialog round-trip",
  );
  page.once("dialog", async (dialog) => {
    promptSeen.push({ type: dialog.type(), message: dialog.message() });
    await dialog.dismiss();
  });
  const confirmResult = await withTimeout(
    page.evaluate(() => confirm("CDP confirm")),
    "confirm dialog round-trip",
  );
  check(
    "JavaScript dialog round-trip",
    promptResult === "agent response" &&
      confirmResult === false &&
      promptSeen[0]?.type === "prompt" &&
      promptSeen[1]?.type === "confirm",
    { promptResult, confirmResult, dialogs: promptSeen },
  );

  const asyncDialogPromise = page.waitForEvent("dialog");
  await page.evaluate(() => {
    globalThis.__asyncDialogResult = "pending";
    setTimeout(() => {
      globalThis.__asyncDialogResult = prompt("Async CDP prompt", "async default");
    }, 25);
  });
  const asyncDialog = await withTimeout(asyncDialogPromise, "asynchronous dialog opening");
  await asyncDialog.accept("async agent response");
  const asyncDialogResult = await withTimeout(
    (async () => {
      for (;;) {
        const value = await page.evaluate(() => globalThis.__asyncDialogResult);
        if (value !== "pending") return value;
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      }
    })(),
    "asynchronous dialog resolution",
  );
  check(
    "asynchronous dialog broker",
    asyncDialog.type() === "prompt" &&
      asyncDialog.message() === "Async CDP prompt" &&
      asyncDialogResult === "async agent response",
    {
      type: asyncDialog.type(),
      message: asyncDialog.message(),
      result: asyncDialogResult,
    },
  );

  const popupPromise = page.waitForEvent("popup");
  await page.evaluate(
    (url) => {
      window.open(url, "steer-popup", "width=640,height=480");
      return true;
    },
    `http://127.0.0.1:${fixturePort}/`,
  );
  const popup = await withTimeout(popupPromise, "window.open popup target");
  await withTimeout(
    (async () => {
      const expected = `http://127.0.0.1:${fixturePort}/`;
      while (popup.url() !== expected) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      }
    })(),
    "popup navigation",
  );
  const popupOpener = await popup.opener();
  check(
    "window.open target materialization",
    popup.url() === `http://127.0.0.1:${fixturePort}/` && popupOpener === page,
    { url: popup.url(), openerMatches: popupOpener === page },
  );
  await popup.close();

  const second = await context.newCDPSession(page);
  await Promise.all([first.send("Runtime.enable"), second.send("Runtime.enable")]);
  const marker = `async-${Date.now()}`;
  const firstConsole = onceEvent(
    first,
    "Runtime.consoleAPICalled",
    (event) => event.args?.some((arg) => arg.value === marker),
  );
  const secondConsole = onceEvent(
    second,
    "Runtime.consoleAPICalled",
    (event) => event.args?.some((arg) => arg.value === marker),
  );
  await first.send("Runtime.evaluate", {
    expression: `setTimeout(() => console.log(${JSON.stringify(marker)}), 40)`,
  });
  const consoleStarted = performance.now();
  const consoleEvents = await withTimeout(
    Promise.all([firstConsole, secondConsole]),
    "two-session async console",
  );
  check("idle async console fan-out", consoleEvents.length === 2, {
    receivers: consoleEvents.length,
    latencyMs: performance.now() - consoleStarted,
  });

  await Promise.all([first.send("Network.enable"), second.send("Network.enable")]);
  const firstAsyncNetwork = onceEvent(
    first,
    "Network.responseReceived",
    (event) => event.response?.url === `http://127.0.0.1:${fixturePort}/async-data`,
  );
  const secondAsyncNetwork = onceEvent(
    second,
    "Network.responseReceived",
    (event) => event.response?.url === `http://127.0.0.1:${fixturePort}/async-data`,
  );
  await first.send("Runtime.evaluate", {
    expression: `globalThis.__asyncFetchResult = "pending";
      globalThis.__asyncFetchDebug = "scheduled";
      setTimeout(async () => {
        globalThis.__asyncFetchDebug = "timer-fired";
        try {
          const response = await fetch(${JSON.stringify(
      `http://127.0.0.1:${fixturePort}/async-data`,
    )});
          globalThis.__asyncFetchDebug = "response-received";
          const value = await response.json();
          globalThis.__asyncFetchResult = value.ok;
        } catch (error) {
          globalThis.__asyncFetchDebug = "error:" + error;
          globalThis.__asyncFetchResult = "error:" + error;
        }
      }, 25)`,
  });
  const asyncFetchResult = await withTimeout(
    (async () => {
      for (;;) {
        const result = await page.evaluate(() => globalThis.__asyncFetchResult);
        if (result !== "pending") return result;
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      }
    })(),
    "asynchronous fetch execution",
  );
  check("asynchronous fetch execution", asyncFetchResult === true, asyncFetchResult);
  const networkEvents = await withTimeout(
    Promise.all([firstAsyncNetwork, secondAsyncNetwork]),
    "two-session idle asynchronous network event",
  );
  const networkEvent = networkEvents[0];
  check(
    "idle async network fan-out",
    asyncFetchResult === true &&
      networkEvents.length === 2 &&
      networkEvent.response?.status === 200 &&
      networkEvent.type === "Fetch",
    {
      fetchResult: asyncFetchResult,
      receivers: networkEvents.length,
      url: networkEvent.response?.url,
      status: networkEvent.response?.status,
      type: networkEvent.type,
    },
  );

  const trust = await first.send("Runtime.evaluate", {
    expression:
      "(() => { let trusted = null; addEventListener('steer-trust', e => trusted = e.isTrusted, { once: true }); dispatchEvent(new Event('steer-trust')); const leakedCapability = Reflect.ownKeys(globalThis).find(key => typeof key === 'string' && key.startsWith('__steerDispatchCapability_')); let escalated = false; if (leakedCapability && typeof globalThis[leakedCapability] === 'function') escalated = globalThis[leakedCapability](() => new Event('steer-escalation').isTrusted); return { trusted, fixedHelper: typeof globalThis.__steerDispatchAsTrusted, fixedOwn: Object.prototype.hasOwnProperty.call(globalThis, '__steerDispatchAsTrusted'), installer: typeof globalThis.__steerInstallTrustedDispatchCapability, leakedCapability: leakedCapability ?? null, escalated }; })()",
    returnByValue: true,
  });
  const trustValue = trust.result.value;
  check(
    "Runtime events remain untrusted",
      trustValue?.trusted === false &&
      trustValue?.fixedHelper === "undefined" &&
      trustValue?.fixedOwn === false &&
      trustValue?.installer === "undefined" &&
      trustValue?.leakedCapability === null &&
      trustValue?.escalated === false,
    trustValue,
  );

  await first.send("Runtime.evaluate", {
    expression: `(() => {
      globalThis.__rightClickEvents = [];
      const target = document.querySelector("#context");
      for (const type of ["mousedown", "contextmenu", "mouseup", "click"]) {
        target.addEventListener(type, (event) => {
          globalThis.__rightClickEvents.push({
            type,
            button: event.button,
            buttons: event.buttons,
            trusted: event.isTrusted,
          });
        });
      }
    })()`,
  });
  await withTimeout(
    first.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 20,
      y: 20,
      button: "right",
      buttons: 2,
      clickCount: 1,
    }),
    "right mouse pressed",
  );
  await withTimeout(
    first.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 20,
      y: 20,
      button: "right",
      buttons: 0,
      clickCount: 1,
    }),
    "right mouse released",
  );
  const rightClickResult = await first.send("Runtime.evaluate", {
    expression: "globalThis.__rightClickEvents",
    returnByValue: true,
  });
  const rightClick = rightClickResult.result.value;
  check(
    "secondary click semantics",
    JSON.stringify(rightClick.map(({ type }) => type)) ===
      JSON.stringify(["mousedown", "contextmenu", "mouseup"]) &&
      rightClick.every((event) => event.button === 2 && event.trusted === true),
    rightClick,
  );

  const jpeg = await first.send("Page.captureScreenshot", { format: "jpeg", quality: 81 });
  const jpegBytes = Buffer.from(jpeg.data, "base64");
  check(
    "JPEG encoding",
    jpegBytes[0] === 0xff && jpegBytes[1] === 0xd8 && jpegBytes[2] === 0xff,
    jpegBytes.subarray(0, 8).toString("hex"),
  );

  const pdf = await first.send("Page.printToPDF", { printBackground: true });
  const pdfBytes = Buffer.from(pdf.data, "base64");
  check(
    "PDF contains document content",
    pdfBytes.includes(Buffer.from("CDP PDF BODY")),
    { bytes: pdfBytes.length, magic: pdfBytes.subarray(0, 8).toString() },
  );

  const expires = Math.floor(Date.now() / 1000) + 3600;
  await first.send("Network.setCookie", {
    name: "cdp_meta",
    value: "yes",
    url: `http://127.0.0.1:${fixturePort}/`,
    httpOnly: true,
    sameSite: "Strict",
    expires,
  });
  const cookies = await first.send("Network.getAllCookies");
  const cookie = cookies.cookies.find((candidate) => candidate.name === "cdp_meta");
  check(
    "cookie metadata round-trip",
    cookie?.httpOnly === true &&
      cookie?.sameSite === "Strict" &&
      Math.abs(cookie.expires - expires) < 2,
    cookie,
  );
  await page.goto(`http://127.0.0.1:${fixturePort}/set-cookie`);
  const serverCookies = await first.send("Network.getAllCookies");
  const serverVisible = serverCookies.cookies.find(
    (candidate) => candidate.name === "server_visible",
  );
  const serverSecret = serverCookies.cookies.find(
    (candidate) => candidate.name === "server_secret",
  );
  const documentCookie = await page.evaluate(() => document.cookie);
  check(
    "server Set-Cookie metadata and HttpOnly isolation",
    serverVisible?.value === "1" &&
      serverSecret?.value === "2" &&
      serverSecret?.httpOnly === true &&
      documentCookie.includes("server_visible=1") &&
      !documentCookie.includes("server_secret=2") &&
      !documentCookie.includes("cdp_meta=yes"),
    { serverVisible, serverSecret, documentCookie },
  );

  downloadRoot = await mkdtemp(join(tmpdir(), "steer-cdp-conformance-"));
  const browserSession = await browser.newBrowserCDPSession();
  await browserSession.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadRoot,
    eventsEnabled: true,
  });
  const downloadPromise = page.waitForEvent("download");
  await page.goto(`http://127.0.0.1:${fixturePort}/download`).catch(() => {});
  const download = await withTimeout(downloadPromise, "download lifecycle");
  const downloadPath = join(downloadRoot, "fixture.bin");
  const downloadBytes = await withTimeout(
    (async () => {
      for (;;) {
        try {
          return await readFile(downloadPath);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
    })(),
    "download persistence",
  );
  check(
    "download bytes precede completion",
    download.suggestedFilename() === "fixture.bin" &&
      downloadBytes?.equals(Buffer.from("steer-cdp-download\u0000bytes")),
    {
      suggestedFilename: download.suggestedFilename(),
      downloadPath,
      bytes: downloadBytes?.length,
    },
  );

  const externalContext = await rawCdpRoundTrip(version.webSocketDebuggerUrl, {
    id: 1,
    method: "Target.createBrowserContext",
    params: {},
  });
  const externalContextId = externalContext.browserContextId;
  const visibleContexts = await browserSession.send("Target.getBrowserContexts");
  const contextTarget = await browserSession.send("Target.createTarget", {
    url: "about:blank",
    browserContextId: externalContextId,
  });
  const contextTargetList = await fetch(`${baseUrl}/json/list`).then((response) =>
    response.json(),
  );
  const contextTargetDescriptor = contextTargetList.find(
    (target) => target.id === contextTarget.targetId,
  );
  await rawCdpRoundTrip(contextTargetDescriptor.webSocketDebuggerUrl, {
    id: 2,
    method: "Page.navigate",
    params: { url: `http://127.0.0.1:${fixturePort}/` },
  });
  await rawCdpRoundTrip(contextTargetDescriptor.webSocketDebuggerUrl, {
    id: 3,
    method: "Network.setCookie",
    params: {
      name: "cross_client",
      value: "shared",
      url: `http://127.0.0.1:${fixturePort}/`,
    },
  });
  const contextCookie = await rawCdpRoundTrip(
    contextTargetDescriptor.webSocketDebuggerUrl,
    {
      id: 4,
      method: "Runtime.evaluate",
      params: { expression: "document.cookie", returnByValue: true },
    },
  );
  const sharedContextCookies = await browserSession.send("Storage.getCookies", {
    browserContextId: externalContextId,
  });
  check(
    "browser context is global across clients",
    visibleContexts.browserContextIds.includes(externalContextId) &&
      contextCookie?.result?.value?.includes("cross_client=shared") &&
      sharedContextCookies.cookies.some(
        (candidate) =>
          candidate.name === "cross_client" && candidate.value === "shared",
      ),
    {
      contextId: externalContextId,
      visibleFromSecondClient:
        visibleContexts.browserContextIds.includes(externalContextId),
      cookie: contextCookie?.result?.value,
      metadataVisibleFromSecondClient: sharedContextCookies.cookies,
    },
  );
  await browserSession.send("Target.disposeBrowserContext", {
    browserContextId: externalContextId,
  });
  await probe("disposeOnDetach browser context lifecycle", async () => {
    const disposable = await rawCdpRoundTrip(version.webSocketDebuggerUrl, {
      id: 5,
      method: "Target.createBrowserContext",
      params: { disposeOnDetach: true },
    });
    await withTimeout(
      (async () => {
        while (true) {
          const contexts = await browserSession.send("Target.getBrowserContexts");
          if (!contexts.browserContextIds.includes(disposable.browserContextId)) return;
          await new Promise((resolveWait) => setTimeout(resolveWait, 5));
        }
      })(),
      "disposeOnDetach cleanup",
    );
    const contexts = await browserSession.send("Target.getBrowserContexts");
    return {
      ok: !contexts.browserContextIds.includes(disposable.browserContextId),
      detail: {
        contextId: disposable.browserContextId,
        remaining: contexts.browserContextIds,
      },
    };
  });
  check(
    "window.open intent remains exactly once",
    context.pages().filter((candidate) => !candidate.isClosed()).length === 1,
    {
      livePages: context
        .pages()
        .filter((candidate) => !candidate.isClosed())
        .map((candidate) => candidate.url()),
    },
  );

  const discoveredPagePromise = context.waitForEvent("page");
  const externalDescriptor = await fetch(
    `${baseUrl}/json/new?url=${encodeURIComponent(`http://127.0.0.1:${fixturePort}/`)}`,
    { method: "PUT" },
  ).then((response) => response.json());
  const discoveredPage = await withTimeout(
    discoveredPagePromise,
    "cross-connection target discovery",
  );
  await withTimeout(
    (async () => {
      const expected = `http://127.0.0.1:${fixturePort}/`;
      while (discoveredPage.url() !== expected) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      }
    })(),
    "discovered target navigation",
  );
  const targetList = await fetch(`${baseUrl}/json/list`).then((response) => response.json());
  const listedTarget = targetList.find((target) => target.id === externalDescriptor.id);
  check(
    "browser-global target discovery",
    discoveredPage.url() === `http://127.0.0.1:${fixturePort}/` &&
      listedTarget?.webSocketDebuggerUrl.endsWith(`/devtools/page/${externalDescriptor.id}`),
    {
      targetId: externalDescriptor.id,
      pageUrl: discoveredPage.url(),
      webSocketDebuggerUrl: listedTarget?.webSocketDebuggerUrl,
    },
  );

  const directPageResult = await rawCdpRoundTrip(listedTarget.webSocketDebuggerUrl, {
    id: 1,
    method: "Runtime.evaluate",
    params: {
      expression: "({ url: document.URL, title: document.title })",
      returnByValue: true,
    },
  });
  const persistedTargets = await fetch(`${baseUrl}/json/list`).then((response) =>
    response.json(),
  );
  check(
    "page endpoint scope and disconnect persistence",
    directPageResult?.result?.value?.url ===
      `http://127.0.0.1:${fixturePort}/` &&
      directPageResult?.result?.value?.title === "Fixture" &&
      persistedTargets.some((target) => target.id === externalDescriptor.id) &&
      !discoveredPage.isClosed(),
    {
      value: directPageResult?.result?.value,
      stillListed: persistedTargets.some(
        (target) => target.id === externalDescriptor.id,
      ),
      pageClosed: discoveredPage.isClosed(),
    },
  );

  const closePromise = discoveredPage.waitForEvent("close");
  const closeResponse = await fetch(`${baseUrl}/json/close/${externalDescriptor.id}`, {
    method: "PUT",
  });
  await withTimeout(closePromise, "cross-connection target close");
  check(
    "browser-global target destruction",
    closeResponse.ok && discoveredPage.isClosed(),
    { status: closeResponse.status, closed: discoveredPage.isClosed() },
  );
}

try {
  await run();
} catch (error) {
  report.failures.push("harness");
  report.checks.harness = { ok: false, detail: error?.stack || String(error) };
  report.asyncFetchDebug = await page
    ?.evaluate(() => ({
      result: globalThis.__asyncFetchResult,
      debug: globalThis.__asyncFetchDebug,
    }))
    .catch((debugError) => ({ evaluationError: String(debugError) }));
  report.fixtureRequests = fixtureRequests;
} finally {
  if (report.failures.length && serverStderr) {
    report.serverStderr = serverStderr.slice(-12_000);
  }
  if (browser) await browser.close().catch(() => {});
  if (steer && steer.exitCode === null) {
    steer.kill("SIGTERM");
    await new Promise((resolveExit) => {
      const timer = setTimeout(resolveExit, 1_000);
      steer.once("exit", () => {
        clearTimeout(timer);
        resolveExit();
      });
    });
    if (steer.exitCode === null) steer.kill("SIGKILL");
  }
  if (fixture) await new Promise((resolveClose) => fixture.close(resolveClose));
  if (downloadRoot) await rm(downloadRoot, { recursive: true, force: true });
}

report.passed = report.failures.length === 0;
console.log(JSON.stringify(report, null, 2));
if (strict && !report.passed) process.exitCode = 1;
