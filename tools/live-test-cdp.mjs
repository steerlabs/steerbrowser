const BASE_URL = process.env.CDP_BASE_URL ?? "ws://localhost:8788/cdp/ws";

class CdpClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = (event) => {
      const message = JSON.parse(event.data.toString());
      if (Object.prototype.hasOwnProperty.call(message, "id") === false) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message));
      } else {
        pending.resolve(message);
      }
    };

    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("websocket error"));
      this.ws.onclose = () => reject(new Error("websocket closed"));
    });
  }

  async close() {
    if (this.ws) {
      this.ws.close();
    }
  }

  async call(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function includes(haystack, needle) {
  return String(haystack ?? "").toLowerCase().includes(String(needle).toLowerCase());
}

async function withClient(handler) {
  const client = new CdpClient(BASE_URL);
  await client.connect();
  try {
    await handler(client);
  } finally {
    await client.close();
  }
}

async function createAttachedTarget(client, url) {
  const created = await client.call("Target.createTarget", { url });
  const targetId = created.result.targetId;
  const attached = await client.call("Target.attachToTarget", { targetId, flatten: true });
  return { targetId, sessionId: attached.result.sessionId };
}

async function runCase(name, handler) {
  const startedAt = Date.now();
  try {
    await withClient(handler);
    console.log(`PASS ${name} ${Date.now() - startedAt}ms`);
    return { name, ok: true };
  } catch (error) {
    console.log(`FAIL ${name} ${Date.now() - startedAt}ms ${error.message}`);
    return { name, ok: false, error: error.message };
  }
}

const cases = [
  [
    "ExampleDom",
    async (client) => {
      const version = await client.call("Browser.getVersion");
      assert(includes(version.result.Browser, "SteerBrowser"), `unexpected browser: ${version.result.Browser}`);
      const { sessionId } = await createAttachedTarget(client, "https://example.com");
      const title = await client.call("Runtime.evaluate", { expression: "document.title" }, sessionId);
      assert(title.result.result.value === "Example Domain", `unexpected title: ${title.result.result.value}`);
      const root = await client.call("DOM.getDocument", {}, sessionId);
      const heading = await client.call("DOM.querySelector", { nodeId: 1, selector: "h1" }, sessionId);
      assert(typeof heading.result.nodeId === "number", "missing h1 node");
      const html = await client.call("DOM.getOuterHTML", { nodeId: heading.result.nodeId }, sessionId);
      assert(includes(html.result.outerHTML, "Example Domain"), "unexpected h1 outerHTML");
      assert(root.result.root.nodeName === "#document", `unexpected root: ${root.result.root.nodeName}`);
    },
  ],
  [
    "WikipediaInputCookies",
    async (client) => {
      const { sessionId } = await createAttachedTarget(client, "https://en.wikipedia.org/wiki/Main_Page");
      const input = await client.call("DOM.querySelector", { nodeId: 1, selector: "[name=\"search\"]" }, sessionId);
      await client.call("DOM.focus", { nodeId: input.result.nodeId }, sessionId);
      await client.call("Input.insertText", { text: "Cloudflare" }, sessionId);
      const value = await client.call(
        "Runtime.evaluate",
        { expression: "document.querySelector(\"[name=\\\"search\\\"]\")?.value" },
        sessionId,
      );
      assert(value.result.result.value === "Cloudflare", `unexpected input value: ${value.result.result.value}`);
      await client.call(
        "Network.setCookies",
        { cookies: [{ name: "sabp", value: "1" }] },
        sessionId,
      );
      const cookies = await client.call("Network.getCookies", {}, sessionId);
      assert(
        cookies.result.cookies.some((cookie) => cookie.name === "sabp" && cookie.value === "1"),
        "missing cookie",
      );
    },
  ],
  [
    "HackerNewsNavigation",
    async (client) => {
      const { sessionId } = await createAttachedTarget(client, "https://news.ycombinator.com");
      await client.call("Page.navigate", { url: "https://news.ycombinator.com/newest" }, sessionId);
      const title = await client.call("Runtime.evaluate", { expression: "document.title" }, sessionId);
      assert(includes(title.result.result.value, "New Links"), `unexpected title: ${title.result.result.value}`);
      const history = await client.call("Page.getNavigationHistory", {}, sessionId);
      assert(history.result.currentIndex >= 0, "missing history index");
      assert(history.result.entries.some((entry) => includes(entry.url, "newest")), "missing newest history entry");
    },
  ],
  [
    "GitHubDocsNavigation",
    async (client) => {
      const { sessionId } = await createAttachedTarget(client, "https://docs.github.com/en");
      await client.call("Page.navigate", { url: "https://docs.github.com/en/actions" }, sessionId);
      const frameTree = await client.call("Page.getFrameTree", {}, sessionId);
      assert(includes(frameTree.result.frameTree.frame.url, "/en/actions"), `unexpected frame url: ${frameTree.result.frameTree.frame.url}`);
      const title = await client.call("Runtime.evaluate", { expression: "document.title" }, sessionId);
      assert(includes(title.result.result.value, "Actions"), `unexpected title: ${title.result.result.value}`);
    },
  ],
];

const results = [];
for (const [name, handler] of cases) {
  results.push(await runCase(name, handler));
}

const failed = results.filter((entry) => !entry.ok);
console.log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  process.exitCode = 1;
}
