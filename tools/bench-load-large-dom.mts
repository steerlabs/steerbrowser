/**
 * Synthetic large-DOM benchmark for PageRuntime.load().
 *
 * Goal: measure per-stage time (parse, stylesheets, frames, scripts, settle,
 * extraction) on agent-relevant document shapes so we can target the hot
 * spots without depending on a live site.
 *
 * Run:
 *   STEER_RUNTIME_TRACE_FILE=bench npx tsx tools/bench-load-large-dom.mts
 *
 * Without the env, just prints overall load() duration + a synthetic snapshot
 * size. With the env, every stage event is on stderr and you can grep.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

function buildAmazonShapedHtml(productCount: number): string {
  const products = Array.from({ length: productCount }, (_, i) => {
    return `
      <div class="s-search-result-item" data-asin="ASIN${i.toString().padStart(6, "0")}" data-component-type="s-search-result">
        <div class="s-product-image-container">
          <a class="s-product-image-link" href="/dp/ASIN${i}"><img class="s-image" src="/images/laptop-${i}.jpg" alt="Product ${i}"></a>
        </div>
        <div class="s-product-info">
          <h2 class="s-product-title"><a class="s-product-title-link" href="/dp/ASIN${i}">Laptop Model ${i} — Premium Build with 16GB RAM</a></h2>
          <div class="s-product-price"><span class="s-price-whole">${800 + (i % 600)}</span>.<span class="s-price-fraction">${(i * 7) % 100}</span></div>
          <div class="s-product-rating"><span class="a-icon-alt">${(3 + (i % 20) / 10).toFixed(1)} out of 5 stars</span><span class="s-review-count">${(i + 1) * 13} reviews</span></div>
          <div class="s-product-features">
            <ul>
              <li>16-inch FHD display</li>
              <li>16GB DDR5 / 1TB SSD</li>
              <li>Intel Core i${5 + (i % 4)} processor</li>
              <li>Backlit keyboard, fingerprint reader</li>
            </ul>
          </div>
          <div class="s-cart-actions">
            <button class="s-add-to-cart" data-asin="ASIN${i}">Add to Cart</button>
            <button class="s-wishlist" data-asin="ASIN${i}">Save</button>
          </div>
        </div>
      </div>
    `;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Amazon.com : laptop search</title>
    <meta name="description" content="Synthetic Amazon-shaped search result page for benchmarking.">
    <link rel="canonical" href="https://www.example.com/s?k=laptop">
    <link rel="icon" href="/favicon.ico">
    <link rel="preconnect" href="https://m.media-amazon.com">
    <style>
      body { font-family: Arial, sans-serif; margin: 0; }
      header { background: #232f3e; color: #fff; padding: 8px 16px; }
      #search-bar { background: #fff; padding: 6px 16px; border-bottom: 1px solid #ddd; }
      .s-result-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; padding: 16px; }
      .s-search-result-item { border: 1px solid #ddd; padding: 12px; }
      .s-product-image-link { display: block; }
      .s-image { max-width: 100%; height: auto; }
      .s-product-title { font-size: 14px; font-weight: 400; }
      .s-product-price { color: #b12704; font-size: 18px; font-weight: 700; }
    </style>
  </head>
  <body>
    <header>
      <a href="/" class="logo">amazon</a>
      <form id="search-form" action="/s" method="GET">
        <input id="twotabsearchtextbox" name="field-keywords" type="text" value="laptop" autocomplete="off">
        <button id="nav-search-submit" type="submit">Search</button>
      </form>
      <a href="/account" id="nav-account">Hello, sign in</a>
      <a href="/cart" id="nav-cart">Cart (0)</a>
    </header>
    <nav id="department-nav">
      ${Array.from({ length: 30 }, (_, i) => `<a href="/dept/${i}">Department ${i}</a>`).join("\n")}
    </nav>
    <div id="search-bar">
      <span>1-${productCount} of over 5,000 results for "laptop"</span>
      <select id="sort-select" name="sort">
        <option value="featured">Featured</option>
        <option value="price-low-high">Price: Low to High</option>
        <option value="price-high-low">Price: High to Low</option>
        <option value="review-rank">Avg. Customer Review</option>
      </select>
    </div>
    <main id="search-results">
      <div class="s-result-grid" data-component-type="s-search-results-list">
        ${products}
      </div>
    </main>
    <footer>
      ${Array.from({ length: 100 }, (_, i) => `<a href="/footer-link-${i}">Footer Link ${i}</a>`).join(" ")}
    </footer>
  </body>
</html>`;
}

interface StageEvent {
  label: string;
  ts: number;
}

const stageEvents: StageEvent[] = [];
const originalStderrWrite = process.stderr.write.bind(process.stderr);

function installStageCapture(): void {
  process.stderr.write = ((chunk: any, ...rest: any[]) => {
    const s = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    if (s.startsWith("[runtime-trace:")) {
      try {
        const start = s.indexOf("] ") + 2;
        const json = s.slice(start);
        const parsed = JSON.parse(json);
        if (parsed.type === "stage" && parsed.data?.label) {
          stageEvents.push({ label: parsed.data.label, ts: parsed.ts ?? Date.now() });
        }
      } catch {
        /* swallow */
      }
      return true; // suppress stage prints
    }
    return (originalStderrWrite as any)(chunk, ...rest);
  }) as any;
}

function summarizeStages(): void {
  if (stageEvents.length === 0) {
    console.log("(no stage events captured — set STEER_RUNTIME_TRACE_FILE)");
    return;
  }
  const start = stageEvents[0].ts;
  const totalSpan = stageEvents.at(-1)!.ts - start;

  console.log(`\nStage timeline (relative ms, total span ${totalSpan} ms):`);
  let prev = start;
  for (const ev of stageEvents) {
    const rel = ev.ts - start;
    const delta = ev.ts - prev;
    console.log(`  +${rel.toString().padStart(5, " ")}ms  (Δ${delta.toString().padStart(5, " ")}ms)  ${ev.label}`);
    prev = ev.ts;
  }

  const phases = new Map<string, number>();
  for (let i = 0; i < stageEvents.length - 1; i++) {
    const span = stageEvents[i + 1].ts - stageEvents[i].ts;
    const label = stageEvents[i].label;
    phases.set(label, (phases.get(label) ?? 0) + span);
  }
  const sorted = [...phases.entries()].sort(([, a], [, b]) => b - a).slice(0, 12);
  console.log(`\nTop 12 longest gaps after each stage:`);
  for (const [label, ms] of sorted) {
    console.log(`  ${ms.toString().padStart(5, " ")}ms after ${label}`);
  }
}

async function main() {
  installStageCapture();
  process.env.STEER_RUNTIME_TRACE_FILE ||= "bench";

  const profile = selectProfile(0);
  const cookieJar = new CookieJar();
  const productCount = Number(process.env.PRODUCT_COUNT ?? 60);
  const html = buildAmazonShapedHtml(productCount);
  console.log(`Generated synthetic HTML: ${(html.length / 1024).toFixed(1)} KB, ${productCount} product cards`);

  const runtime = new PageRuntime();
  const start = Date.now();

  // Patch internal phases to attribute time outside the trace stages.
  // The renderer doesn't currently emit stage events for window setup or
  // post-complete extraction; we wrap them externally for the bench.
  const phaseTimings: Array<{ phase: string; ms: number }> = [];
  const beforeFirstStage = Date.now();
  process.stdout.write(`Calling load()...\n`);

  const skipExtraction = process.env.SKIP_EXTRACTION === "1";
  const snapshot = await runtime.load({
    html,
    url: "https://www.example.com/s?k=laptop",
    profile,
    cookieJar,
    timeout: 30_000,
    scriptTimeout: 30_000,
    responseHeaders: { "content-type": "text/html; charset=utf-8" },
    skipExtraction,
  });
  const loadMs = Date.now() - start;
  if (skipExtraction) console.log("(skipExtraction=ON)");

  // Compute approximate window-setup + extraction time from stage timeline.
  // First stage event = end of window setup.
  // Last stage event = start of post-complete work (snapshot + extraction).
  if (stageEvents.length > 0) {
    const firstStageRel = stageEvents[0].ts - start;
    const lastStageRel = stageEvents.at(-1)!.ts - start;
    phaseTimings.push({ phase: "window-setup-and-facades", ms: firstStageRel });
    phaseTimings.push({ phase: "initializeDocument-stages", ms: lastStageRel - firstStageRel });
    phaseTimings.push({ phase: "post-complete-snapshot+extraction", ms: loadMs - lastStageRel });
  }
  void beforeFirstStage;

  console.log(`\nload() returned in ${loadMs} ms`);
  console.log(`  title length: ${snapshot.title.length}`);
  console.log(`  links: ${snapshot.links.length}`);
  console.log(`  forms: ${snapshot.forms.length}`);
  console.log(`  interactables: ${snapshot.interactables.length}`);
  console.log(`  text length: ${snapshot.text.length}`);
  console.log(`  warnings: ${snapshot.warnings?.length ?? 0}`);

  summarizeStages();

  if (phaseTimings.length > 0) {
    console.log(`\nPhase attribution (totals to ${loadMs} ms):`);
    for (const { phase, ms } of phaseTimings) {
      console.log(`  ${ms.toString().padStart(5, " ")}ms  ${phase}`);
    }
  }

  // Test extraction in isolation to see if that's where time goes.
  const extractStart = Date.now();
  const second = await runtime.render({ scriptTimeout: 0 });
  const extractMs = Date.now() - extractStart;
  console.log(`\nIsolated render({scriptTimeout:0}) after load: ${extractMs} ms (${second.interactables.length} interactables)`);

  // Did first walk materialize the DOM? Time a fresh document walk.
  const docNow = (runtime as any).document;
  const wt0 = Date.now();
  const allCount = docNow.querySelectorAll("*").length;
  const wt1 = Date.now();
  console.log(`querySelectorAll('*') after load: ${wt1 - wt0}ms (${allCount} elements)`);

  // Compare with bare extraction (no render lifecycle): import the helpers
  // and run them directly against the live document.
  const { extractContent, createExtractionContext } = await import("../src/extraction/content.js");
  const { extractInteractables } = await import("../src/extraction/interactables.js");
  const doc = (runtime as any).document;
  const url = "https://www.example.com/s?k=laptop";
  const ctx1 = createExtractionContext();
  const t0 = Date.now();
  const ec = extractContent(doc, url, ctx1);
  const t1 = Date.now();
  const ctx2 = createExtractionContext();
  const ei = extractInteractables(doc, ctx2);
  const t2 = Date.now();
  console.log(`\nBare extraction:  extractContent=${t1 - t0}ms (links=${ec.links.length})  extractInteractables=${t2 - t1}ms (n=${ei.length})`);

  // Run again — cached?
  const ctx3 = createExtractionContext();
  const t3 = Date.now();
  const ec2 = extractContent(doc, url, ctx3);
  const t4 = Date.now();
  console.log(`Cached extractContent (2nd call): ${t4 - t3}ms (links=${ec2.links.length})`);

  await runtime.close();
}

main().catch((err) => {
  console.error("Bench failed:", err);
  process.exit(1);
});
