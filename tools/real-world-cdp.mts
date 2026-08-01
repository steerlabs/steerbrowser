/**
 * Real-world CDP interaction test. Drives BrowserSession through what an
 * AI agent would actually do on the open web: navigate, search, fill
 * forms, click links, and follow redirects. Each scenario reports
 * PASS/FAIL plus timing, link counts, and any warnings.
 *
 * Scenarios:
 *   1. DuckDuckGo HTML — fill search box + submit form → verify results page
 *   2. Wikipedia       — navigate + click internal article link → verify destination
 *   3. HackerNews      — click first story → verify comments page navigation
 *   4. httpbin /forms/post — fill multiple input fields + submit → verify echo
 *
 * Each scenario runs in its own BrowserSession to exercise full
 * teardown/reuse. Final report fails the process if any scenario errors.
 */
import type { Env } from "../src/env.js";
import { BrowserSession } from "../src/session/browser-session.js";
import type { InteractionRequest } from "../src/session/types.js";

class FakeStorage {
  private map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> { return this.map.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.map.set(key, value); }
  async delete(key: string): Promise<void> { this.map.delete(key); }
  async deleteAll(): Promise<void> { this.map.clear(); }
  async setAlarm(_t: number): Promise<void> {}
  async getAlarm(): Promise<number | null> { return null; }
  async deleteAlarm(): Promise<void> {}
}
class FakeDoId {
  constructor(private readonly s: string) {}
  toString(): string { return this.s; }
  equals(o: { toString(): string }): boolean { return o.toString() === this.s; }
  readonly name = this.s;
}

function makeSession(label: string): BrowserSession {
  const fakeCtx: any = {
    id: new FakeDoId(`real-${label}`),
    storage: new FakeStorage(),
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  };
  const fakeEnv = {
    SESSIONS: {} as any,
    CHROME_SOLVER_URL: undefined,
    PROXY_BRIDGE_URL: undefined,
  } satisfies Partial<Env> as unknown as Env;
  const session = new BrowserSession(fakeCtx, fakeEnv);
  (session as any).ctx = fakeCtx;
  (session as any).env = fakeEnv;
  return session;
}

interface StepResult {
  step: string;
  ok: boolean;
  ms: number;
  detail: string;
}

interface ScenarioResult {
  name: string;
  ok: boolean;
  totalMs: number;
  steps: StepResult[];
  err?: string;
}

async function timed<T>(step: string, fn: () => Promise<T>): Promise<{ result: T; ms: number; err?: string }> {
  const start = Date.now();
  try {
    const result = await fn();
    return { result, ms: Date.now() - start };
  } catch (e) {
    return { result: null as any, ms: Date.now() - start, err: e instanceof Error ? e.message : String(e) };
  }
}

async function findInput(session: BrowserSession, predicate: (item: any) => boolean): Promise<string | null> {
  const html = (session as any).currentHtml as string | undefined;
  if (!html) return null;
  // Mine the latest extraction for input candidates
  const extraction = (session as any).lastExtraction;
  if (extraction?.interactables) {
    for (const item of extraction.interactables) {
      if (predicate(item)) return item.selector;
    }
  }
  return null;
}

// ─── Scenario 1: DuckDuckGo HTML search ────────────────────────────────
async function scenarioDuckDuckGo(): Promise<ScenarioResult> {
  const name = "duckduckgo-search";
  const t0 = Date.now();
  const steps: StepResult[] = [];
  const session = makeSession(name);
  let err: string | undefined;
  try {
    // Step 1: initialize
    const init = await timed("initialize", () => session.initializeCdp({ url: "https://html.duckduckgo.com/html/" }));
    steps.push({
      step: "initialize",
      ok: !init.err,
      ms: init.ms,
      detail: init.err ?? `links=${init.result?.links?.length ?? 0}, title="${(init.result as any)?.title?.slice(0, 60) ?? ""}"`,
    });
    if (init.err) throw new Error(init.err);

    // Step 2: find the search input by attribute (interactables don't expose tagName)
    const searchInput = (init.result.interactables ?? []).find(
      (i: any) => i.attributes?.name === "q",
    );
    steps.push({
      step: "locate-search",
      ok: Boolean(searchInput),
      ms: 0,
      detail: searchInput ? `selector=${searchInput.selector}` : "no input[name=q] in interactables",
    });
    if (!searchInput) throw new Error("search input not found");

    // Step 3: fill it
    const fill = await timed("fill", () =>
      session.interactCdp({ type: "fill", selector: searchInput.selector, value: "claude code anthropic" } as InteractionRequest),
    );
    steps.push({
      step: "fill",
      ok: !fill.err && !fill.result?.error,
      ms: fill.ms,
      detail: fill.err ?? fill.result?.error ?? "filled",
    });
    if (fill.err || fill.result?.error) throw new Error(fill.err ?? fill.result?.error);

    // Step 4: submit
    const submit = await timed("submit", () =>
      session.interactCdp({ type: "submit", selector: searchInput.selector } as InteractionRequest),
    );
    steps.push({
      step: "submit",
      ok: !submit.err && !submit.result?.error,
      ms: submit.ms,
      detail: submit.err ?? submit.result?.error ?? `navigated=${submit.result?.navigated ?? "?"} links=${submit.result?.links?.length ?? 0}`,
    });
    if (submit.err) throw new Error(submit.err);

    // Step 5: verify result content mentions our query
    const html = (submit.result as any)?.html ?? "";
    const titleStr = (submit.result as any)?.title ?? "";
    const hasResults =
      typeof html === "string" &&
      (html.toLowerCase().includes("claude") || titleStr.toLowerCase().includes("claude"));
    steps.push({
      step: "verify-results",
      ok: hasResults,
      ms: 0,
      detail: hasResults
        ? `title="${titleStr.slice(0, 80)}"`
        : `no 'claude' substring; title="${titleStr.slice(0, 80)}" htmlLen=${html.length}`,
    });
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  } finally {
    try { await session.dispose(); } catch (e) { err = (err ? err + " | " : "") + "dispose: " + (e instanceof Error ? e.message : String(e)); }
  }
  return { name, ok: !err && steps.every((s) => s.ok), totalMs: Date.now() - t0, steps, err };
}

// ─── Scenario 2: Wikipedia internal navigation ─────────────────────────
async function scenarioWikipedia(): Promise<ScenarioResult> {
  const name = "wikipedia-link-click";
  const t0 = Date.now();
  const steps: StepResult[] = [];
  const session = makeSession(name);
  let err: string | undefined;
  try {
    const init = await timed("initialize", () => session.initializeCdp({ url: "https://en.wikipedia.org/wiki/Web_browser" }));
    steps.push({
      step: "initialize",
      ok: !init.err,
      ms: init.ms,
      detail: init.err ?? `links=${init.result?.links?.length ?? 0}`,
    });
    if (init.err) throw new Error(init.err);

    // Find a same-origin /wiki/ article link (skip namespaces like Wikipedia:, Help:, Special:)
    const articleLink = (init.result.links ?? []).find((l: any) => {
      if (typeof l.href !== "string") return false;
      try {
        const u = new URL(l.href, "https://en.wikipedia.org/wiki/Web_browser");
        if (u.hostname !== "en.wikipedia.org") return false;
        const m = u.pathname.match(/^\/wiki\/([^:#]+)$/);
        return Boolean(m && m[1] !== "Web_browser");
      } catch { return false; }
    });
    steps.push({
      step: "locate-link",
      ok: Boolean(articleLink),
      ms: 0,
      detail: articleLink ? `→ ${articleLink.href}` : "no internal /wiki/ link",
    });
    if (!articleLink) throw new Error("no internal article link found");

    // Use navigateCdp (the simplest emulation of "click an article link"
    // in a CDP-like flow — most CDP tools resolve link clicks to
    // navigations of that link's href).
    const targetUrl = new URL(articleLink.href, "https://en.wikipedia.org/").href;
    const nav = await timed("navigate-link", () => session.navigateCdp(targetUrl));
    steps.push({
      step: "navigate-link",
      ok: !nav.err,
      ms: nav.ms,
      detail: nav.err ?? `links=${nav.result?.links?.length ?? 0} title="${(nav.result as any)?.title?.slice(0, 60) ?? ""}"`,
    });
    if (nav.err) throw new Error(nav.err);

    const titleHasArticle = String((nav.result as any)?.title ?? "").length > 5;
    steps.push({
      step: "verify-destination",
      ok: titleHasArticle,
      ms: 0,
      detail: titleHasArticle
        ? `title="${(nav.result as any).title.slice(0, 80)}"`
        : `empty/short title`,
    });
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  } finally {
    try { await session.dispose(); } catch (e) { err = (err ? err + " | " : "") + "dispose: " + (e instanceof Error ? e.message : String(e)); }
  }
  return { name, ok: !err && steps.every((s) => s.ok), totalMs: Date.now() - t0, steps, err };
}

// ─── Scenario 3: HackerNews — click first story ────────────────────────
async function scenarioHackerNews(): Promise<ScenarioResult> {
  const name = "hackernews-click-story";
  const t0 = Date.now();
  const steps: StepResult[] = [];
  const session = makeSession(name);
  let err: string | undefined;
  try {
    const init = await timed("initialize", () => session.initializeCdp({ url: "https://news.ycombinator.com/" }));
    steps.push({
      step: "initialize",
      ok: !init.err,
      ms: init.ms,
      detail: init.err ?? `links=${init.result?.links?.length ?? 0}`,
    });
    if (init.err) throw new Error(init.err);

    // First /item?id= link is the comments page for the top story.
    const commentsLink = (init.result.links ?? []).find(
      (l: any) => typeof l.href === "string" && /\/item\?id=/.test(l.href),
    );
    steps.push({
      step: "locate-comments",
      ok: Boolean(commentsLink),
      ms: 0,
      detail: commentsLink ? `→ ${commentsLink.href}` : "no /item link",
    });
    if (!commentsLink) throw new Error("no /item?id= link");

    const targetUrl = new URL(commentsLink.href, "https://news.ycombinator.com/").href;
    const nav = await timed("navigate-comments", () => session.navigateCdp(targetUrl));
    steps.push({
      step: "navigate-comments",
      ok: !nav.err,
      ms: nav.ms,
      detail: nav.err ?? `links=${nav.result?.links?.length ?? 0} title="${(nav.result as any)?.title?.slice(0, 60) ?? ""}"`,
    });
    if (nav.err) throw new Error(nav.err);

    const html = (nav.result as any)?.html ?? "";
    const looksLikeComments =
      typeof html === "string" &&
      (html.includes('class="comment"') || html.includes('comhead') || html.includes('class="athing"'));
    steps.push({
      step: "verify-comments",
      ok: looksLikeComments,
      ms: 0,
      detail: looksLikeComments ? "comment markup present" : `no comment markup; htmlLen=${html.length}`,
    });
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  } finally {
    try { await session.dispose(); } catch (e) { err = (err ? err + " | " : "") + "dispose: " + (e instanceof Error ? e.message : String(e)); }
  }
  return { name, ok: !err && steps.every((s) => s.ok), totalMs: Date.now() - t0, steps, err };
}

// ─── Scenario 4: httpbin form submission ───────────────────────────────
async function scenarioHttpbinForm(): Promise<ScenarioResult> {
  const name = "httpbin-form-fill-submit";
  const t0 = Date.now();
  const steps: StepResult[] = [];
  const session = makeSession(name);
  let err: string | undefined;
  try {
    const init = await timed("initialize", () => session.initializeCdp({ url: "https://httpbin.org/forms/post" }));
    steps.push({
      step: "initialize",
      ok: !init.err,
      ms: init.ms,
      detail: init.err ?? `forms=${init.result?.forms?.length ?? 0} interactables=${init.result?.interactables?.length ?? 0}`,
    });
    if (init.err) throw new Error(init.err);

    const interactables: any[] = init.result.interactables ?? [];
    const findField = (name: string) =>
      interactables.find((i: any) => i.attributes?.name === name);

    const customer = findField("custname");
    const tel = findField("custtel");
    const email = findField("custemail");
    steps.push({
      step: "locate-fields",
      ok: Boolean(customer && tel && email),
      ms: 0,
      detail: `customer=${customer?.selector ?? "?"} tel=${tel?.selector ?? "?"} email=${email?.selector ?? "?"}`,
    });
    if (!customer || !tel || !email) throw new Error("missing form fields");

    const fill1 = await timed("fill-customer", () =>
      session.interactCdp({ type: "fill", selector: customer.selector, value: "Claude Tester" }),
    );
    steps.push({ step: "fill-customer", ok: !fill1.err && !fill1.result?.error, ms: fill1.ms, detail: fill1.err ?? fill1.result?.error ?? "ok" });
    if (fill1.err) throw new Error(fill1.err);

    const fill2 = await timed("fill-tel", () =>
      session.interactCdp({ type: "fill", selector: tel.selector, value: "555-0100" }),
    );
    steps.push({ step: "fill-tel", ok: !fill2.err && !fill2.result?.error, ms: fill2.ms, detail: fill2.err ?? fill2.result?.error ?? "ok" });
    if (fill2.err) throw new Error(fill2.err);

    const fill3 = await timed("fill-email", () =>
      session.interactCdp({ type: "fill", selector: email.selector, value: "test@example.com" }),
    );
    steps.push({ step: "fill-email", ok: !fill3.err && !fill3.result?.error, ms: fill3.ms, detail: fill3.err ?? fill3.result?.error ?? "ok" });
    if (fill3.err) throw new Error(fill3.err);

    // Find submit button — by attribute type or by selector pattern (httpbin uses bare <button>)
    const submitBtn = interactables.find((i: any) =>
      i.attributes?.type === "submit" ||
      (typeof i.selector === "string" && /\bbutton\b/.test(i.selector) && !i.attributes?.name),
    );
    steps.push({
      step: "locate-submit",
      ok: Boolean(submitBtn),
      ms: 0,
      detail: submitBtn ? `selector=${submitBtn.selector}` : "no submit button",
    });
    if (!submitBtn) throw new Error("no submit button");

    const submit = await timed("submit-form", () =>
      session.interactCdp({ type: "click", selector: submitBtn.selector }),
    );
    steps.push({
      step: "submit-form",
      ok: !submit.err && !submit.result?.error,
      ms: submit.ms,
      detail: submit.err ?? submit.result?.error ?? `navigated=${submit.result?.navigated ?? "?"} title="${(submit.result as any)?.title?.slice(0, 60) ?? ""}"`,
    });
    if (submit.err) throw new Error(submit.err);

    // httpbin echoes the POST body in the response page; check for our values
    const html = (submit.result as any)?.html ?? "";
    const echoed =
      typeof html === "string" &&
      (html.includes("Claude Tester") || html.includes("test@example.com"));
    steps.push({
      step: "verify-echo",
      ok: echoed,
      ms: 0,
      detail: echoed ? "form values echoed in response" : `no echo; htmlLen=${html.length}`,
    });
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  } finally {
    try { await session.dispose(); } catch (e) { err = (err ? err + " | " : "") + "dispose: " + (e instanceof Error ? e.message : String(e)); }
  }
  return { name, ok: !err && steps.every((s) => s.ok), totalMs: Date.now() - t0, steps, err };
}

// ─── Driver ────────────────────────────────────────────────────────────
const overall = Date.now();
const results: ScenarioResult[] = [];
results.push(await scenarioDuckDuckGo());
results.push(await scenarioWikipedia());
results.push(await scenarioHackerNews());
results.push(await scenarioHttpbinForm());

console.log("\n══════════════════════════════════════════════════════════════════════");
console.log("  REAL-WORLD CDP TEST REPORT");
console.log("══════════════════════════════════════════════════════════════════════\n");

let failed = 0;
for (const r of results) {
  const status = r.ok ? "✓ PASS" : "✗ FAIL";
  console.log(`${status}  ${r.name.padEnd(32)}  ${(r.totalMs / 1000).toFixed(1)}s`);
  for (const s of r.steps) {
    const m = s.ok ? "  ✓" : "  ✗";
    const time = s.ms > 0 ? ` (${s.ms}ms)` : "";
    console.log(`${m}    ${s.step}${time}: ${s.detail}`);
  }
  if (r.err) console.log(`     err: ${r.err}`);
  if (!r.ok) failed++;
  console.log();
}

const totalSec = ((Date.now() - overall) / 1000).toFixed(1);
console.log("══════════════════════════════════════════════════════════════════════");
console.log(`  TOTAL: ${results.length - failed}/${results.length} scenarios pass in ${totalSec}s`);
console.log("══════════════════════════════════════════════════════════════════════");

process.exit(failed > 0 ? 1 : 0);
