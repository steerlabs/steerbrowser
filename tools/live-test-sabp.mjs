const BASE_URL = process.env.SABP_BASE_URL ?? "http://localhost:8788";

async function rpc(method, params) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(`${BASE_URL}/sabp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Math.floor(Math.random() * 1e9),
        method,
        params,
      }),
    });

    if (response.status === 503 && attempt < 3) {
      await sleep(500 * (attempt + 1));
      continue;
    }

    try {
      const payload = await response.json();
      if (payload.error) {
        throw new Error(`${method}: ${payload.error.message}`);
      }
      return payload.result;
    } catch (error) {
      if (attempt < 3) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
  throw new Error(`${method}: request failed after retries`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function includes(haystack, needle) {
  return String(haystack ?? "").toLowerCase().includes(String(needle).toLowerCase());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runCase(name, handler) {
  const startedAt = Date.now();
  try {
    await handler();
    console.log(`PASS ${name} ${Date.now() - startedAt}ms`);
    return { name, ok: true };
  } catch (error) {
    console.log(`FAIL ${name} ${Date.now() - startedAt}ms ${error.message}`);
    return { name, ok: false, error: error.message };
  }
}

async function createSession(url) {
  const created = await rpc("session.create", { url });
  return created.sessionId;
}

const cases = [
  [
    "ExampleDomain",
    async () => {
      const sessionId = await createSession("https://example.com");
      const extract = await rpc("page.extract", {
        sessionId,
        extraction: {
          fields: {
            heading: { selector: "h1", value: "text", trim: true },
          },
        },
      });
      assert(extract.data.heading === "Example Domain", `unexpected heading: ${extract.data.heading}`);
    },
  ],
  [
    "HackerNewsNewest",
    async () => {
      const sessionId = await createSession("https://news.ycombinator.com");
      const result = await rpc("page.act", {
        sessionId,
        action: {
          type: "click",
          target: { kind: "text", value: "new", exact: true },
        },
      });
      assert(includes(result.observation.url, "newest"), `unexpected url: ${result.observation.url}`);
      assert(includes(result.observation.title, "New Links"), `unexpected title: ${result.observation.title}`);
    },
  ],
  [
    "WikipediaSearch",
    async () => {
      const sessionId = await createSession("https://en.wikipedia.org/wiki/Main_Page");
      await rpc("page.act", {
        sessionId,
        action: { type: "focus", target: { kind: "name", value: "search" } },
      });
      await rpc("page.act", {
        sessionId,
        action: { type: "type", value: "Cloudflare" },
      });
      const result = await rpc("page.act", {
        sessionId,
        action: { type: "submit" },
      });
      assert(includes(result.observation.url, "/Cloudflare"), `unexpected url: ${result.observation.url}`);
      assert(includes(result.observation.title, "Cloudflare"), `unexpected title: ${result.observation.title}`);
    },
  ],
  [
    "PythonSearch",
    async () => {
      const sessionId = await createSession("https://www.python.org");
      await rpc("page.act", {
        sessionId,
        action: { type: "fill", target: { kind: "name", value: "q" }, value: "asyncio" },
      });
      const result = await rpc("page.act", {
        sessionId,
        action: { type: "submit", target: { kind: "name", value: "q" } },
      });
      assert(includes(result.observation.url, "search"), `unexpected url: ${result.observation.url}`);
      assert(includes(result.observation.url, "asyncio"), `unexpected url: ${result.observation.url}`);
    },
  ],
  [
    "DuckDuckGoSearch",
    async () => {
      const sessionId = await createSession("https://html.duckduckgo.com/html/");
      await rpc("page.act", {
        sessionId,
        action: { type: "fill", target: { kind: "name", value: "q" }, value: "openai" },
      });
      const result = await rpc("page.act", {
        sessionId,
        action: { type: "submit", target: { kind: "name", value: "q" } },
      });
      assert(includes(result.observation.url, "duckduckgo.com"), `unexpected url: ${result.observation.url}`);
      assert(includes(result.observation.title, "openai"), `unexpected title: ${result.observation.title}`);
    },
  ],
  [
    "MDNHome",
    async () => {
      const sessionId = await createSession("https://developer.mozilla.org/en-US/");
      const observed = await rpc("page.observe", { sessionId });
      assert(
        includes(observed.observation.title, "MDN"),
        `unexpected title: ${observed.observation.title}`,
      );
    },
  ],
  [
    "CloudflareWorkers",
    async () => {
      const sessionId = await createSession("https://developers.cloudflare.com/");
      const result = await rpc("page.act", {
        sessionId,
        action: {
          type: "click",
          target: { kind: "href", value: "/workers/", exact: false },
        },
      });
      assert(includes(result.observation.url, "workers"), `unexpected url: ${result.observation.url}`);
    },
  ],
  [
    "GitHubDocsActions",
    async () => {
      const sessionId = await createSession("https://docs.github.com/en");
      const result = await rpc("page.act", {
        sessionId,
        action: {
          type: "click",
          target: { kind: "href", value: "/en/actions", exact: false },
        },
      });
      assert(includes(result.observation.url, "actions"), `unexpected url: ${result.observation.url}`);
    },
  ],
  [
    "RustLearn",
    async () => {
      const sessionId = await createSession("https://www.rust-lang.org/");
      const result = await rpc("page.act", {
        sessionId,
        action: { type: "click", target: { kind: "text", value: "Learn", exact: true } },
      });
      assert(includes(result.observation.url, "learn"), `unexpected url: ${result.observation.url}`);
    },
  ],
  [
    "NodejsDocs",
    async () => {
      const sessionId = await createSession("https://nodejs.org/en");
      const result = await rpc("page.act", {
        sessionId,
        action: {
          type: "click",
          target: { kind: "text", value: "Docs", exact: true },
        },
      });
      assert(includes(result.observation.url, "docs"), `unexpected url: ${result.observation.url}`);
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
