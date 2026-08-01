/**
 * End-to-end agent flow benchmark on a synthetic Amazon-shaped page,
 * exercising the loadSite() helper that the live-site tests use AND the
 * common agent operations (querySelector, fill, evaluate).
 *
 * No network — uses a hermetic HTTP server.
 */
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { fetchDocumentWithChallengeHandling } from "../src/navigation/document-loader.js";

function buildAmazonShapedHtml(productCount: number): string {
  const products = Array.from({ length: productCount }, (_, i) => `
    <div class="s-search-result-item" data-asin="ASIN${i.toString().padStart(6, "0")}" data-component-type="s-search-result">
      <div class="s-product-image-container">
        <a class="s-product-image-link" href="/dp/ASIN${i}"><img class="s-image" src="/images/laptop-${i}.jpg" alt="Product ${i}"></a>
      </div>
      <div class="s-product-info">
        <h2 class="s-product-title"><a class="s-product-title-link" href="/dp/ASIN${i}">Laptop Model ${i} — Premium Build with 16GB RAM</a></h2>
        <div class="s-product-price"><span class="s-price-whole">${800 + (i % 600)}</span>.<span class="s-price-fraction">${(i * 7) % 100}</span></div>
        <div class="s-product-rating"><span class="a-icon-alt">${(3 + (i % 20) / 10).toFixed(1)} out of 5 stars</span><span class="s-review-count">${(i + 1) * 13} reviews</span></div>
        <div class="s-cart-actions">
          <button class="s-add-to-cart" data-asin="ASIN${i}">Add to Cart</button>
        </div>
      </div>
    </div>
  `).join("\n");

  return `<!doctype html><html><head><title>Amazon.com : laptop search</title><meta charset="utf-8"></head><body>
    <header><a href="/" class="logo">amazon</a><form id="search-form" action="/s" method="GET"><input id="twotabsearchtextbox" name="field-keywords" type="text" value="laptop"><button type="submit">Search</button></form></header>
    <main id="search-results"><div class="s-result-grid">${products}</div></main>
  </body></html>`;
}

async function main() {
  const productCount = Number(process.env.PRODUCT_COUNT ?? 300);
  const html = buildAmazonShapedHtml(productCount);
  console.log(`HTML size: ${(html.length / 1024).toFixed(1)} KB, ${productCount} products`);

  // Start a hermetic HTTP server.
  const server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-cache");
    res.end(html);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/s?k=laptop`;

  const profile = selectProfile(0);
  const cookieJar = new CookieJar();

  // 1. Document fetch
  const t1 = Date.now();
  const fetched = await fetchDocumentWithChallengeHandling(url, {
    profile, cookieJar, timeout: 30_000,
  });
  console.log(`fetchDocumentWithChallengeHandling: ${Date.now() - t1} ms, ${fetched.html.length} bytes`);

  // 2. PageRuntime load (agent-native fast path: skipExtraction)
  const runtime = new PageRuntime();
  const t2 = Date.now();
  const _initial = await runtime.load({
    html: fetched.html,
    url: fetched.finalUrl,
    profile,
    cookieJar,
    timeout: 30_000,
    scriptTimeout: 30_000,
    responseHeaders: {},
    skipExtraction: true,
  });
  console.log(`runtime.load (skipExtraction): ${Date.now() - t2} ms`);

  // 3. Agent operations on lazy DOM. Each evaluate / act sets
  // skipExtraction:true — the agent-native fast path. Extraction
  // (text/links/forms/interactables) only happens when the agent
  // explicitly observes (steps 4-5 below).
  const t3 = Date.now();
  const r1 = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: 'return document.querySelector("#twotabsearchtextbox") ? "found" : "missing"',
      timeout: 5000,
    },
    skipExtraction: true,
  });
  console.log(`evaluate(querySelector #twotabsearchtextbox): ${Date.now() - t3} ms = ${r1.evaluationResult}`);

  const t4 = Date.now();
  const r2 = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: 'return document.querySelectorAll("[data-component-type=\\"s-search-result\\"]").length',
      timeout: 5000,
    },
    skipExtraction: true,
  });
  console.log(`evaluate(count s-search-result): ${Date.now() - t4} ms = ${r2.evaluationResult}`);

  const t5 = Date.now();
  await runtime.render({
    scriptTimeout: 0,
    action: { type: "fill", selector: "#twotabsearchtextbox", value: "laptop bag", force: true },
    skipExtraction: true,
  });
  console.log(`act(fill #twotabsearchtextbox): ${Date.now() - t5} ms`);

  const t6 = Date.now();
  const r3 = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: 'return document.querySelector("#twotabsearchtextbox").value',
      timeout: 5000,
    },
    skipExtraction: true,
  });
  console.log(`evaluate(read input value): ${Date.now() - t6} ms = "${r3.evaluationResult}"`);

  // 4. First full observation (pays one-time materialization cost)
  const t7 = Date.now();
  const observation = await runtime.render({
    scriptTimeout: 0,
  });
  console.log(`first full observe (render): ${Date.now() - t7} ms, ${observation.interactables.length} interactables, ${observation.links.length} links`);

  // 5. Second observation (warm)
  const t8 = Date.now();
  const observation2 = await runtime.render({ scriptTimeout: 0 });
  console.log(`second full observe (warm): ${Date.now() - t8} ms, ${observation2.interactables.length} interactables`);

  await runtime.close();
  await new Promise<void>((r) => server.close(() => r()));

  console.log("\n--- TOTAL agent loop ---");
  console.log(`From fetch to first interactive use: ${Date.now() - t1} ms`);
}

main().catch((err) => { console.error(err); process.exit(1); });
