#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { initWasm, Resvg } from "@resvg/resvg-wasm";

import { selectProfile } from "../src/fingerprint/profiles.ts";
import { renderPage } from "../src/renderer/engine.ts";

const require = createRequire(import.meta.url);
const API_URL = "https://api.openai.com/v1/responses";
const MODEL = process.env.OPENAI_CUA_MODEL ?? "gpt-5.4";
const key = process.env.OPENAI_API_KEY;

if (!key) {
  console.log("SKIP computer-use smoke: OPENAI_API_KEY is not set.");
  process.exit(0);
}

await initResvg();

const profile = selectProfile(7);
let currentHtml = `<!doctype html>
<html>
  <head><title>SteerVisual CUA Smoke</title></head>
  <body>
    <main style="width: 760px">
      <h1>SteerVisual Checkout</h1>
      <p>Use the computer to open filters and type penguin in the search box.</p>
      <button id="filters">Show filters</button>
      <form id="search-form">
        <label for="query">Search</label>
        <input id="query" name="query" placeholder="Search products">
      </form>
      <p id="status">Waiting</p>
      <script>
        document.querySelector("#filters").addEventListener("click", () => {
          document.querySelector("#filters").textContent = "Filters open";
          document.querySelector("#status").textContent = "Filters panel is open";
          document.body.setAttribute("data-filters-open", "true");
        });
        document.querySelector("#query").addEventListener("input", (event) => {
          document.querySelector("#status").textContent = "Search: " + event.target.value;
        });
      </script>
    </main>
  </body>
</html>`;

let response = await createResponse({
  model: MODEL,
  tools: [{ type: "computer" }],
  input:
    "Use the computer tool. Open the filters panel, then type penguin in the search box. Stop when the page status confirms the search text.",
});

for (let turn = 0; turn < 6; turn++) {
  const computerCall = response.output?.find((item) => item.type === "computer_call");
  if (!computerCall) {
    console.log(JSON.stringify({
      ok: true,
      turns: turn,
      finalText: extractOutputText(response),
      page: summarizeHtml(currentHtml),
    }, null, 2));
    process.exit(0);
  }

  const actionLog = [];
  for (const action of computerCall.actions ?? []) {
    actionLog.push(await applyComputerAction(action));
  }

  const png = await capturePng();
  response = await createResponse({
    model: MODEL,
    tools: [{ type: "computer" }],
    previous_response_id: response.id,
    input: [
      {
        type: "computer_call_output",
        call_id: computerCall.call_id,
        output: {
          type: "computer_screenshot",
          image_url: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
          detail: "original",
        },
      },
    ],
  });

  console.log(JSON.stringify({ turn, actions: actionLog, page: summarizeHtml(currentHtml) }));
}

throw new Error("Computer-use smoke exceeded turn limit.");

async function capturePng() {
  const rendered = await renderPage({
    html: currentHtml,
    url: "https://steer.local/cua-smoke",
    profile,
    captureVisual: true,
    scriptTimeout: 0,
  });
  currentHtml = rendered.html;
  if (!rendered.visual) throw new Error("No visual snapshot returned.");
  return svgToPng(rendered.visual.svg);
}

async function applyComputerAction(action) {
  switch (action.type) {
    case "screenshot":
    case "wait":
      return { type: action.type };
    case "click":
    case "double_click": {
      const rendered = await renderPage({
        html: currentHtml,
        url: "https://steer.local/cua-smoke",
        profile,
        action: { type: "click", x: Number(action.x), y: Number(action.y) },
        captureVisual: true,
        scriptTimeout: 0,
      });
      currentHtml = rendered.html;
      return { type: action.type, x: action.x, y: action.y, warnings: rendered.warnings ?? [] };
    }
    case "type": {
      const rendered = await renderPage({
        html: currentHtml,
        url: "https://steer.local/cua-smoke",
        profile,
        action: { type: "type", selector: "#query", value: String(action.text ?? "") },
        captureVisual: true,
        scriptTimeout: 0,
      });
      currentHtml = rendered.html;
      return { type: action.type, text: action.text, warnings: rendered.warnings ?? [] };
    }
    case "keypress": {
      const key = Array.isArray(action.keys) ? action.keys[0] : action.key;
      const rendered = await renderPage({
        html: currentHtml,
        url: "https://steer.local/cua-smoke",
        profile,
        action: { type: "press", key: normalizeKey(String(key ?? "")) },
        captureVisual: true,
        scriptTimeout: 0,
      });
      currentHtml = rendered.html;
      return { type: action.type, key, warnings: rendered.warnings ?? [] };
    }
    case "scroll":
      return { type: "scroll", x: action.x, y: action.y, scroll_x: action.scroll_x, scroll_y: action.scroll_y };
    case "move":
    case "drag":
      return { type: action.type, ignored: true };
    default:
      return { type: action.type ?? "unknown", ignored: true };
  }
}

async function createResponse(payload) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OpenAI response failed (${response.status}): ${text.slice(0, 1000)}`);
  }
  return JSON.parse(text);
}

async function initResvg() {
  const wasmPath = require.resolve("@resvg/resvg-wasm/index_bg.wasm");
  const wasm = await readFile(wasmPath);
  await initWasm(wasm);
}

function svgToPng(svg) {
  const resvg = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      defaultFontFamily: "serif",
    },
    background: "#f7f4ed",
  });
  try {
    return resvg.render().asPng();
  } finally {
    resvg.free();
  }
}

function normalizeKey(key) {
  const map = {
    ENTER: "Enter",
    RETURN: "Enter",
    ESC: "Escape",
    ESCAPE: "Escape",
    TAB: "Tab",
    SPACE: " ",
    BACKSPACE: "Backspace",
    DELETE: "Delete",
    DEL: "Delete",
  };
  return map[key.toUpperCase()] ?? key;
}

function extractOutputText(response) {
  return (response.output ?? [])
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? "")
    .filter(Boolean)
    .join("\n");
}

function summarizeHtml(html) {
  return {
    filtersOpen: html.includes('data-filters-open="true"'),
    hasPenguin: html.toLowerCase().includes("penguin"),
  };
}
