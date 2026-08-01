import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { NativeRuntime } from "../runtime/native-client.js";
import {
  nativeListenBlockedBySandbox,
  nativeListenUrlFromOutput,
} from "./native-server-fixture.js";

interface JsonRpcCall {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

function runtimeWithSession(): NativeRuntime {
  const runtime = new NativeRuntime("http://native.test");
  (runtime as unknown as { sessionId: string }).sessionId = "session-123";
  runtime.currentUrl = "https://example.test/start";
  return runtime;
}

function stubSabp(calls: JsonRpcCall[]): void {
  vi.stubGlobal("fetch", async (_url: string | URL, init?: RequestInit) => {
    const call = JSON.parse(String(init?.body)) as JsonRpcCall;
    calls.push(call);

    const state = { currentUrl: "https://example.test/final" };
    let result: unknown;
    switch (call.method) {
      case "session.create":
        result = { sessionId: "session-created", state };
        break;
      case "page.navigate":
        result = { state };
        break;
      case "page.retry":
        result = { state };
        break;
      case "runtime.evaluate":
        result = { value: "Ready", state };
        break;
      case "page.agentNext":
        result = { agentNext: { action: "continue" }, challenge: null };
        break;
      case "network.getLog":
        result = { network: { entries: [], summary: { returnedRequests: 0 } } };
        break;
      case "network.setExtraHTTPHeaders":
        result = { state };
        break;
      case "dialog.list":
        result = { dialogs: [{ kind: "confirm", message: "Continue?", accepted: true }] };
        break;
      case "dialog.setHandler":
        result = { applied: true };
        break;
      case "clipboard.read":
        result = { text: "agent-pasted" };
        break;
      case "clipboard.write":
        result = { applied: true };
        break;
      case "page.windowOpens":
        result = { opens: [{ url: "/oauth", target: "auth", features: "popup" }] };
        break;
      case "page.observe":
        result = {
          observation: {
            url: "https://example.test/final",
            title: "Ready",
            extraction: {
              title: "Ready",
              text: "Ready",
              html: "<!doctype html><title>Ready</title>",
              links: [],
              forms: [],
              meta: {},
              interactables: [],
            },
          },
        };
        break;
      case "page.extract":
        result = { data: { title: "Ready" }, state };
        break;
      case "page.resolve":
        result = { matches: [{ selector: "#save", kind: "text", score: 1 }], state };
        break;
      case "page.actBatch":
        result = { result: { ok: true, actions: 2, dispatched: 2 }, state };
        break;
      case "page.recover":
        result = { recovered: true, stopReason: "content-ready", state };
        break;
      default:
        result = { ready: true, timedOut: false, state };
        break;
    }

    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: call.id,
      result,
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

describe("NativeRuntime agent-native methods", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes server metrics and compact session inventory without a loaded page session", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const requestUrl = new URL(String(url));
      calls.push({ url: requestUrl.toString(), method: init?.method });

      if (requestUrl.pathname === "/metrics") {
        return new Response(JSON.stringify({
          service: "steer-native",
          sessions: {
            current: 2,
            lifecycleEnforcement: {
              runs: 3,
              removedByReason: {
                idleExpired: 1,
                pressureEvicted: 2,
              },
            },
          },
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (requestUrl.pathname === "/sessions") {
        expect(requestUrl.searchParams.get("limit")).toBe("10");
        expect(requestUrl.searchParams.get("sort")).toBe("oldest");
        expect(requestUrl.searchParams.get("agentAction")).toBe("human-handoff");
        expect(requestUrl.searchParams.get("challengeType")).toBe("datadome");
        return new Response(JSON.stringify({
          count: 2,
          matched: 1,
          returned: 1,
          sessions: [{
            sessionId: "blocked-session",
            agentNext: { action: "human-handoff" },
            challengeType: "datadome",
          }],
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`unexpected REST request ${requestUrl}`);
    });

    const runtime = new NativeRuntime("http://native.test");
    const metrics = await runtime.getServerMetrics();
    const inventory = await runtime.listSessions({
      limit: 10,
      sort: "oldest",
      agentAction: "human-handoff",
      challengeType: "datadome",
    });

    expect(metrics.sessions?.current).toBe(2);
    expect(metrics.sessions?.lifecycleEnforcement?.removedByReason?.pressureEvicted).toBe(2);
    expect(inventory.sessions?.[0]?.sessionId).toBe("blocked-session");
    expect(calls).toEqual([
      { url: "http://native.test/metrics", method: "GET" },
      {
        url: "http://native.test/sessions?limit=10&sort=oldest&agentAction=human-handoff&challengeType=datadome",
        method: "GET",
      },
    ]);
  });

  it("sends bearer tokens on SABP and REST supervisor requests", async () => {
    const calls: Array<{ path: string; authorization: string | null }> = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const requestUrl = new URL(String(url));
      const headers = new Headers(init?.headers);
      calls.push({
        path: requestUrl.pathname,
        authorization: headers.get("authorization"),
      });

      if (requestUrl.pathname === "/sabp") {
        const call = JSON.parse(String(init?.body)) as JsonRpcCall;
        return new Response(JSON.stringify({
          jsonrpc: "2.0",
          id: call.id,
          result: { value: "ok" },
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (requestUrl.pathname === "/metrics") {
        return new Response(JSON.stringify({ service: "steer-native" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`unexpected authorized request ${requestUrl}`);
    });

    const runtime = new NativeRuntime("http://native.test", { token: "secret-token" });
    (runtime as unknown as { sessionId: string }).sessionId = "session-123";

    await runtime.evaluate("return document.title");
    await runtime.getServerMetrics();

    expect(calls).toEqual([
      { path: "/sabp", authorization: "Bearer secret-token" },
      { path: "/metrics", authorization: "Bearer secret-token" },
    ]);
  });

  it("routes evaluate, extract, resolve, waitFor, recover, and cheap probes through SABP methods", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    const evaluated = await runtime.evaluate("document.title");
    const agentNext = await runtime.getAgentNext();
    const network = await runtime.getNetworkLog({
      limit: 5,
      errorsOnly: true,
      includeBodies: false,
    });
    const headers = await runtime.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    const extracted = await runtime.extract({ fields: { title: "h1" } });
    const resolved = await runtime.resolve({ kind: "text", value: "Save", limit: 3 });
    const waited = await runtime.waitFor({ selector: "#ready", timeoutMs: 250 });
    const recovered = await runtime.recover({ maxRetries: 2, maxBackoffMs: 0 });

    expect(evaluated.value).toBe("Ready");
    expect(agentNext?.agentNext?.action).toBe("continue");
    expect(network?.entries).toEqual([]);
    expect(headers.state?.currentUrl).toBe("https://example.test/final");
    expect(extracted.data).toEqual({ title: "Ready" });
    expect(resolved.matches).toEqual([{ selector: "#save", kind: "text", score: 1 }]);
    expect(waited.ready).toBe(true);
    expect(recovered.recovered).toBe(true);
    expect(runtime.currentUrl).toBe("https://example.test/final");
    expect(calls.map((call) => call.method)).toEqual([
      "runtime.evaluate",
      "page.agentNext",
      "network.getLog",
      "network.setExtraHTTPHeaders",
      "page.extract",
      "page.resolve",
      "page.waitFor",
      "page.recover",
    ]);
    expect(calls[0]?.params).toMatchObject({
      sessionId: "session-123",
      expression: "document.title",
      includeObservation: false,
    });
    expect(calls[1]?.params).toEqual({
      sessionId: "session-123",
    });
    expect(calls[2]?.params).toMatchObject({
      sessionId: "session-123",
      limit: 5,
      errorsOnly: true,
      includeBodies: false,
    });
    expect(calls[3]?.params).toMatchObject({
      sessionId: "session-123",
      headers: { "Accept-Language": "en-US" },
    });
    expect(calls[4]?.params).toMatchObject({
      sessionId: "session-123",
      fields: { title: "h1" },
      includeObservation: false,
    });
    expect(calls[5]?.params).toMatchObject({
      sessionId: "session-123",
      kind: "text",
      value: "Save",
      limit: 3,
    });
    expect(calls[5]?.params).not.toHaveProperty("includeObservation");
    expect(calls[6]?.params).toMatchObject({
      sessionId: "session-123",
      selector: "#ready",
      timeoutMs: 250,
      includeObservation: false,
    });
    expect(calls[7]?.params).toMatchObject({
      sessionId: "session-123",
      maxRetries: 2,
      maxBackoffMs: 0,
      includeObservation: false,
    });
  });

  it("keeps observation opt-in explicit for evaluate, extract, waitFor, and recover", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    await runtime.evaluate("document.body.innerText", { includeObservation: true });
    await runtime.extract({ selector: "main", includeObservation: true });
    await runtime.waitFor({ expression: "window.ready", includeObservation: true });
    await runtime.recover({ includeObservation: true });

    expect(calls[0]?.params).toMatchObject({ includeObservation: true });
    expect(calls[1]?.params).toMatchObject({ includeObservation: true });
    expect(calls[2]?.params).toMatchObject({ includeObservation: true });
    expect(calls[3]?.params).toMatchObject({ includeObservation: true });
  });

  it("forwards render evaluation deadlines to the native protocol", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    await runtime.render({
      evaluation: {
        expression: "document.title",
        timeout: 1_250,
      },
      skipExtraction: true,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("runtime.evaluate");
    expect(calls[0]?.params).toMatchObject({
      sessionId: "session-123",
      expression: "document.title",
      timeoutMs: 1_250,
      includeObservation: false,
    });
  });

  it("keeps network bodies opt-in for direct and high-level capture probes", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    await runtime.getNetworkLog();
    await runtime.getNetworkLog({ includeBodies: true, limit: 1 });
    await runtime.render({ captureNetwork: true });

    const networkCalls = calls.filter((call) => call.method === "network.getLog");
    expect(networkCalls).toHaveLength(3);
    expect(networkCalls[0]?.params).toMatchObject({
      sessionId: "session-123",
      includeBodies: false,
    });
    expect(networkCalls[1]?.params).toMatchObject({
      sessionId: "session-123",
      includeBodies: true,
      limit: 1,
    });
    expect(networkCalls[2]?.params).toMatchObject({
      sessionId: "session-123",
      includeBodies: false,
    });
  });

  it("exposes dialog, clipboard, and popup side channels without observation snapshots", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    const dialogs = await runtime.listDialogs();
    const handler = await runtime.setDialogHandler({ mode: "dismiss", promptText: "typed by agent" });
    const wrote = await runtime.writeClipboard("agent-pasted");
    const clipboard = await runtime.readClipboard();
    const opens = await runtime.getWindowOpens();

    expect(dialogs.dialogs).toEqual([{ kind: "confirm", message: "Continue?", accepted: true }]);
    expect(handler.applied).toBe(true);
    expect(wrote.applied).toBe(true);
    expect(clipboard.text).toBe("agent-pasted");
    expect(opens.opens).toEqual([{ url: "/oauth", target: "auth", features: "popup" }]);
    expect(calls.map((call) => call.method)).toEqual([
      "dialog.list",
      "dialog.setHandler",
      "clipboard.write",
      "clipboard.read",
      "page.windowOpens",
    ]);
    expect(calls[0]?.params).toEqual({ sessionId: "session-123" });
    expect(calls[1]?.params).toMatchObject({
      sessionId: "session-123",
      mode: "dismiss",
      promptText: "typed by agent",
    });
    expect(calls[2]?.params).toMatchObject({
      sessionId: "session-123",
      text: "agent-pasted",
    });
    expect(calls[3]?.params).toEqual({ sessionId: "session-123" });
    expect(calls[4]?.params).toEqual({ sessionId: "session-123" });
  });

  it("passes load skipExtraction through as observation-free native navigation", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);

    const freshRuntime = new NativeRuntime("http://native.test");
    const firstLoad = await freshRuntime.load({
      html: "",
      url: "https://example.test/first",
      profile: {} as never,
      seed: 4,
      headers: { "Accept-Language": "en-US" },
      skipExtraction: true,
    });
    expect(firstLoad.html).toContain("https://example.test/final");
    expect(freshRuntime.currentUrl).toBe("https://example.test/final");

    const existingRuntime = runtimeWithSession();
    const secondLoad = await existingRuntime.load({
      html: "",
      url: "https://example.test/second",
      profile: {} as never,
      skipExtraction: true,
    });
    expect(secondLoad.html).toContain("https://example.test/final");
    expect(existingRuntime.currentUrl).toBe("https://example.test/final");

    expect(calls.map((call) => call.method)).toEqual([
      "session.create",
      "page.navigate",
    ]);
    expect(calls[0]?.params).toMatchObject({
      url: "https://example.test/first",
      seed: 4,
      headers: { "Accept-Language": "en-US" },
      includeObservation: false,
    });
    expect(calls[1]?.params).toMatchObject({
      sessionId: "session-123",
      url: "https://example.test/second",
      includeObservation: false,
    });
  });

  it("uses page.actBatch for multi-action agent setup without a final observation", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    const result = await runtime.actBatch?.([
      { type: "fill", selector: "#email", value: "ada@example.test" },
      { type: "click", selector: "#submit" },
    ], { skipExtraction: true });

    expect(result?.html).toContain("https://example.test/final");
    expect(runtime.currentUrl).toBe("https://example.test/final");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("page.actBatch");
    expect(calls[0]?.params).toMatchObject({
      sessionId: "session-123",
      includeObservation: false,
      actions: [
        {
          type: "fill",
          target: { kind: "css", value: "#email" },
          value: "ada@example.test",
        },
        {
          type: "click",
          target: { kind: "css", value: "#submit" },
        },
      ],
    });
  });

  it("routes retryNavigation to page.retry with observation-free state sync", async () => {
    const calls: JsonRpcCall[] = [];
    stubSabp(calls);
    const runtime = runtimeWithSession();

    const result = await runtime.retryNavigation?.({
      url: "https://example.test/original",
      skipExtraction: true,
    });

    expect(result?.html).toContain("https://example.test/final");
    expect(runtime.currentUrl).toBe("https://example.test/final");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("page.retry");
    expect(calls[0]?.params).toMatchObject({
      sessionId: "session-123",
      url: "https://example.test/original",
      includeObservation: false,
    });
  });
});

describe("native server fixture", () => {
  it("parses the Rust-assigned ephemeral listen address", () => {
    expect(nativeListenUrlFromOutput("STEER_NATIVE_LISTEN=127.0.0.1:49152\n")).toBe(
      "http://127.0.0.1:49152",
    );
    expect(nativeListenUrlFromOutput("unrelated output")).toBeNull();
  });

  it("recognizes sandbox-localhost bind failures before live-site runs", () => {
    expect(nativeListenBlockedBySandbox("Error: listen EPERM: operation not permitted 127.0.0.1")).toBe(true);
    expect(nativeListenBlockedBySandbox("Error: Operation not permitted (os error 1)\n")).toBe(true);
    expect(nativeListenBlockedBySandbox("Error: listen EADDRINUSE: address already in use 127.0.0.1")).toBe(false);
  });

  it("asks `steer serve` to print its kernel-assigned listen address", () => {
    const source = readFileSync(new URL("./native-server-fixture.ts", import.meta.url), "utf8");
    expect(source).toContain('spawn(binary, ["serve"]');
    expect(source).toContain('STEER_NATIVE_PORT: "0"');
    expect(source).toContain('STEER_NATIVE_PRINT_ADDR: "1"');
  });

  it("caches sandbox bind failures instead of respawning doomed servers", () => {
    const source = readFileSync(new URL("./native-server-fixture.ts", import.meta.url), "utf8");
    expect(source).toContain("let cachedBindError: Error | null = null");
    expect(source).toContain("if (cachedBindError) throw cachedBindError");
    expect(source).toContain("cachedBindError = error");
  });
});
