/**
 * Shared helpers for live-site integration tests. Every test in this folder
 * that drives a real website (fetch → render → interact) routes through these
 * utilities so the fetch/parse/block-detection semantics stay consistent.
 *
 * Consumers:
 *   - src/__tests__/full-site-validation.test.ts
 *   - src/__tests__/antibot-interaction.test.ts
 */

import { expect } from "vitest";
import type { FingerprintProfile } from "../types.js";
import { CookieJar } from "../browser/cookies.js";
import { detectChallenge } from "../browser/challenge.js";
import { NativeRuntime } from "../runtime/native-client.js";
import type { RenderResult } from "../runtime/contract.js";
import type { BrowserRuntime } from "../runtime/types.js";
import type { ChallengeHandoffResponse, PageObservation, RuntimeDiagnostics } from "../protocol/types.js";
import { ensureNativeServer } from "./native-server-fixture.js";

// Default fingerprint profile for live-site tests. The native server
// owns the actual fingerprint surface and picks its own profile based
// on the optional `seed` parameter on `/browse` / `/sessions`. This
// stub is opaque on the wire — only its presence on `RuntimeLoadOptions`
// matters for the contract; the field values are ignored on the
// native path. Cast through `unknown` to avoid pinning the TS test
// harness to every transient field on the canonical type.
export const DEFAULT_PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;
export const DEFAULT_TIMEOUT = 25_000;

export interface LoadSiteOptions {
  keepScripts?: boolean;
  timeout?: number;
  scriptTimeout?: number;
  seed?: number;
  seedFallback?: number[];
  profile?: FingerprintProfile;
}

export function stripScripts(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<object\b[^>]*\/?>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "");
}

export function responseHeadersToRecord(response: Response): Record<string, string> {
  const record: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

function extractVisibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// Hard block signatures — visible-text phrases that should only appear on a
// real block/challenge page. "your browser is not supported" is intentionally
// excluded because major sites (Ticketmaster, etc.) ship it as a progressive-
// enhancement banner inside their normal HTML that JS hides at hydration.
const HARD_BLOCK_PHRASES = [
  "just a moment...",
  "verify you are human",
  "please verify you are human",
  "please click to verify",
  "please wait for verification",
  "robot check",
  "access denied",
  "scripts are being blocked",
  "please enable javascript and cookies",
  "unable to give you access to our site",
];

/**
 * Detect whether the returned HTML is a server-level block page.
 *
 * Earlier versions keyword-matched on the full (un-stripped) HTML which
 * false-positived on every normal page that ships a reCAPTCHA lib reference,
 * has the word "blocked" in a support-docs link, etc. Now:
 *
 *   - challengeType !== "none" → trust the challenge detector, blocked
 *   - status is a hard-error (401/403/429/503) → blocked
 *   - visible body text is SMALL (real block pages are < 3KB of visible text,
 *     they're just "verify you're human" + a button + a footer) AND matches
 *     a strict block phrase → blocked
 *   - otherwise not blocked (large normal pages may contain block phrases as
 *     banners, scripts, or help-docs references)
 */
export function looksBlockedHtml(status: number, html: string, challengeType: string): boolean {
  if (challengeType !== "none") return true;
  if (status === 401 || status === 403 || status === 429 || status === 503) return true;

  const visibleText = extractVisibleText(html);
  // Real block pages are a single short sentence + button + footer, rarely
  // > 3KB. Anything larger with the phrase is a banner on a normal page.
  if (visibleText.length > 3_000) return false;

  for (const phrase of HARD_BLOCK_PHRASES) {
    if (visibleText.includes(phrase)) return true;
  }
  // "you don't have permission to access ... on this server" is the Apache
  // 403 template, sometimes served with status 200 from middleboxes.
  if (
    visibleText.includes("you don't have permission to access") &&
    visibleText.includes("on this server")
  ) {
    return true;
  }
  return false;
}

export interface LoadedSite {
  runtime: BrowserRuntime;
  status: number;
  finalUrl: string;
  rawHtml: string;
  html: string;
  challengeType: string;
  blocked: boolean;
  documentSource: string;
  initialChallengeType: string;
  finalChallengeType: string;
  challengeSolved: boolean;
  snapshot: Awaited<ReturnType<NativeRuntime["render"]>>;
  cookieJar: CookieJar;
  diagnostics?: Awaited<ReturnType<NativeRuntime["getRuntimeDiagnostics"]>>;
  challengeHandoff?: Awaited<ReturnType<NativeRuntime["getChallengeHandoff"]>>;
  loadAttempts?: SiteLoadAttempt[];
}

export interface SiteLoadAttempt {
  seed?: number;
  sameSessionRetry?: number;
  status: number;
  finalUrl: string;
  blocked: boolean;
  challengeType: string;
  title?: string;
  textLength?: number;
  linkCount?: number;
  diagnostics?: LoadedSite["diagnostics"];
  challengeHandoff?: LoadedSite["challengeHandoff"];
  documentHints?: {
    setCookieCount?: number;
    acceptChCount?: number;
    server?: string;
    cacheStatus?: string;
    challengeUrlType?: string;
  };
}

export function classifyLoadedDocument(
  status: number,
  html: string,
  title: string,
  diagnostics?: RuntimeDiagnostics,
): { blocked: boolean; challengeType: string } {
  const htmlChallenge = detectChallenge(status, html, title);
  const nativeChallenge = diagnostics?.challenge;
  const agentNext = diagnostics?.agentNext;
  const nativeChallengeType = nativeChallenge?.type ?? agentNext?.challengeType;
  const nativeAction = agentNext?.action ?? nativeChallenge?.recommendedAction;
  const nativeContentUsable = agentNext?.contentUsable ?? nativeChallenge?.contentUsable;
  const nativeDetected =
    nativeChallenge?.detected === true ||
    (nativeChallengeType !== undefined && nativeChallengeType !== "none") ||
    nativeAction === "backoff-retry" ||
    nativeAction === "human-handoff";
  const nativeBlocked = nativeDetected && nativeContentUsable !== true;

  if (nativeBlocked) {
    return {
      blocked: true,
      challengeType: nativeChallengeType ?? (htmlChallenge.type !== "none" ? htmlChallenge.type : "native"),
    };
  }

  return {
    blocked: looksBlockedHtml(status, html, htmlChallenge.type),
    challengeType: htmlChallenge.type,
  };
}

export async function loadSite(
  url: string,
  opts: LoadSiteOptions = {},
): Promise<LoadedSite> {
  const seeds = [opts.seed, ...(opts.seedFallback ?? [])];
  let previousAttempts: SiteLoadAttempt[] = [];
  for (let index = 0; index < seeds.length; index += 1) {
    const site = siteWithPriorLoadAttempts(
      await loadSiteNative(url, { ...opts, seed: seeds[index] }),
      previousAttempts,
    );
    if (!site.blocked || shouldStopSeedFallback(site) || index === seeds.length - 1) {
      return site;
    }
    previousAttempts = site.loadAttempts ?? previousAttempts;
    await site.runtime.close().catch(() => undefined);
  }
  return loadSiteNative(url, opts);
}

/**
 * Native runtime adapter for live-site tests. Spawns (lazy, once)
 * the Rust steer-server, points NativeRuntime at it, and lets the
 * native engine drive fetch + render + extraction end-to-end.
 *
 * Notes on shape parity with the edge path:
 *   - `status` is reported as 200 when the observation has content,
 *     0 when the observation is empty. Native doesn't surface the
 *     final HTTP status through SABP today; this is a best-effort
 *     proxy that the corpus can lean on. Failing tests that need
 *     the real status will be a Track D punch-list item.
 *   - `rawHtml` and `html` come from the observation's extraction —
 *     after native renders. There's no pre-render raw HTML on this
 *     path; for tests that need it, the edge path is the source of
 *     truth until native exposes a `network.getLog` lookup hook.
 *   - `challengeType` combines HTML challenge matching with native
 *     `runtime.diagnostics` / `agentNext`, so strict tests fail on
 *     native-detected interstitials even if the rendered HTML detector
 *     misses a site-specific marker.
 *   - `documentSource` is "native-runtime" — distinct from any of the
 *     edge values so tests can detect which engine produced them.
 */
async function loadSiteNative(
  url: string,
  opts: LoadSiteOptions,
): Promise<LoadedSite> {
  const baseUrl = await ensureNativeServer();
  const cookieJar = new CookieJar();
  const runtime = new NativeRuntime(baseUrl, {
    token: process.env.STEER_TOKEN ?? process.env.STEER_API_TOKEN,
  });

  const result = await runtime.load({
    html: "",
    url,
    profile: opts.profile ?? DEFAULT_PROFILE,
    cookieJar,
    timeout: opts.timeout ?? DEFAULT_TIMEOUT,
    scriptTimeout: opts.scriptTimeout ?? 0,
    seed: opts.seed,
    responseHeaders: {},
  });

  // Pull the network log so the test can read the actual HTTP status of
  // the navigation document. Anti-bot sites that hard-block return 403/429
  // with content; without this the corpus would conflate "blocked with
  // content" and "OK with content" into status=200. Use the dedicated
  // getNetworkLog() rather than render({captureNetwork}) — render also
  // fires page.observe, which re-walks every link/form/interactable on
  // the page (hundreds of ms on a heavy SPA) for no gain here, since
  // load() already returned a fresh observation.
  const networkLog = await getNavigationNetworkLog(runtime);
  const documentStatus = pickDocumentStatus(networkLog?.entries);

  const finalUrl = runtime.currentUrl ?? url;
  const html = result.html ?? "";
  const hasContent = (result.text?.length ?? 0) > 0
    || (result.links?.length ?? 0) > 0
    || (result.interactables?.length ?? 0) > 0;
  const status = documentStatus ?? (hasContent ? 200 : 0);
  const diagnostics = await runtime.getRuntimeDiagnostics?.();
  const classification = classifyLoadedDocument(status, html, result.title ?? "", diagnostics);
  const baseSite = {
    runtime,
    status,
    finalUrl,
    rawHtml: html,
    html,
    challengeType: classification.challengeType,
    blocked: classification.blocked,
    documentSource: "native-runtime",
    initialChallengeType: classification.challengeType,
    finalChallengeType: classification.challengeType,
    challengeSolved: classification.challengeType === "none" && hasContent,
    snapshot: result,
    cookieJar,
    diagnostics,
  } satisfies LoadedSite;
  const challengeHandoff = baseSite.blocked
    ? await runtime.getChallengeHandoff?.({ includeVisual: false })
    : undefined;
  const site: LoadedSite = {
    ...baseSite,
    challengeHandoff,
    loadAttempts: [{
      seed: opts.seed,
      sameSessionRetry: 0,
      status,
      finalUrl,
      blocked: baseSite.blocked,
      challengeType: classification.challengeType,
      title: result.title,
      textLength: result.text?.length ?? 0,
      linkCount: result.links?.length ?? 0,
      diagnostics,
      challengeHandoff,
    }],
  };

  if (site.blocked && runtime.recover && !shouldStopSeedFallback(site)) {
    const recovered = await runtime.recover({
      includeObservation: true,
    });
    if (recovered.observation) {
      const recoveredNetworkLog = await getNavigationNetworkLog(runtime);
      const recoveredStatus = pickDocumentStatus(recoveredNetworkLog?.entries);
      const recoveredDiagnostics = await runtime.getRuntimeDiagnostics?.();
      const provisional = siteWithRecoveredObservation(site, recovered.observation, {
        status: recoveredStatus,
        finalUrl: runtime.currentUrl ?? recovered.observation.url ?? site.finalUrl,
        diagnostics: recoveredDiagnostics,
        sameSessionRetry: recovered.retries ?? 1,
      });
      const recoveredHandoff = provisional.blocked
        ? await runtime.getChallengeHandoff?.({ includeVisual: false })
        : undefined;
      return siteWithRecoveredObservation(site, recovered.observation, {
        status: recoveredStatus,
        finalUrl: runtime.currentUrl ?? recovered.observation.url ?? site.finalUrl,
        diagnostics: recoveredDiagnostics,
        challengeHandoff: recoveredHandoff,
        sameSessionRetry: recovered.retries ?? 1,
      });
    }
  }

  return site;
}

export function siteWithPriorLoadAttempts(
  site: LoadedSite,
  previousAttempts: SiteLoadAttempt[],
): LoadedSite {
  if (previousAttempts.length === 0) return site;
  const loadAttempts = [...previousAttempts, ...(site.loadAttempts ?? [])];
  return {
    ...site,
    initialChallengeType: previousAttempts[0]?.challengeType ?? site.initialChallengeType,
    loadAttempts,
  };
}

export function siteWithRecoveredObservation(
  site: LoadedSite,
  observation: PageObservation,
  options: {
    status?: number;
    finalUrl?: string;
    diagnostics?: RuntimeDiagnostics;
    challengeHandoff?: ChallengeHandoffResponse;
    sameSessionRetry?: number;
  } = {},
): LoadedSite {
  const snapshot = snapshotFromObservation(observation);
  const finalUrl = options.finalUrl ?? observation.url ?? site.finalUrl;
  const html = snapshot.html ?? "";
  const hasContent = snapshotHasContent(snapshot);
  const status = options.status ?? (hasContent ? 200 : 0);
  const classification = classifyLoadedDocument(
    status,
    html,
    snapshot.title ?? observation.title ?? "",
    options.diagnostics,
  );
  const previousAttempts = site.loadAttempts ?? [];
  const previousAttempt = previousAttempts[previousAttempts.length - 1];
  const challengeHandoff = classification.blocked ? options.challengeHandoff : undefined;
  const attempt: SiteLoadAttempt = {
    seed: previousAttempt?.seed,
    sameSessionRetry: options.sameSessionRetry,
    status,
    finalUrl,
    blocked: classification.blocked,
    challengeType: classification.challengeType,
    title: snapshot.title,
    textLength: snapshot.text?.length ?? 0,
    linkCount: snapshot.links?.length ?? 0,
    diagnostics: options.diagnostics,
    challengeHandoff,
  };

  return {
    ...site,
    status,
    finalUrl,
    rawHtml: html,
    html,
    challengeType: classification.challengeType,
    blocked: classification.blocked,
    finalChallengeType: classification.challengeType,
    challengeSolved: classification.challengeType === "none" && hasContent,
    snapshot,
    diagnostics: options.diagnostics,
    challengeHandoff,
    loadAttempts: [...previousAttempts, attempt],
  };
}

function snapshotFromObservation(observation: PageObservation): RenderResult {
  return {
    title: observation.extraction?.title ?? observation.title ?? "",
    text: observation.extraction?.text ?? "",
    html: observation.extraction?.html ?? "",
    links: observation.extraction?.links ?? [],
    forms: observation.extraction?.forms ?? [],
    meta: observation.extraction?.meta ?? {},
    interactables: observation.extraction?.interactables ?? [],
    visual: observation.extraction?.visual ?? observation.visual ?? undefined,
  };
}

function snapshotHasContent(snapshot: Pick<RenderResult, "text" | "links" | "interactables">): boolean {
  return (snapshot.text?.length ?? 0) > 0
    || (snapshot.links?.length ?? 0) > 0
    || (snapshot.interactables?.length ?? 0) > 0;
}

function pickDocumentStatus(entries: ReadonlyArray<{
  resourceType?: string | null;
  status?: number;
}> | undefined): number | undefined {
  if (!entries || entries.length === 0) return undefined;
  // Most recent document entry — last one in the log. Native records
  // a single document entry per `page.navigate`/`session.create`, but
  // the engine may have prior history entries for chained navigations.
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.resourceType === "Document" || entry.resourceType === "document") {
      return typeof entry.status === "number" ? entry.status : undefined;
    }
  }
  // Fall back to the first entry — usually the navigation document on
  // sessions that haven't issued any sub-resource fetches yet.
  return typeof entries[0]?.status === "number" ? entries[0].status : undefined;
}

async function getNavigationNetworkLog(runtime: NativeRuntime): Promise<Awaited<ReturnType<NativeRuntime["getNetworkLog"]>>> {
  return runtime.getNetworkLog({
    resourceType: "document",
    includeBodies: false,
  });
}

export async function evaluate<T>(
  runtime: BrowserRuntime,
  expression: string,
  timeout = 10_000,
): Promise<T> {
  // Agent-native fast path: skipExtraction means render() returns the eval
  // result without paying the full extractRuntimeState tree walk. On a
  // 1000-element page that walk costs ~750 ms; agents that just probe
  // state with querySelector / querySelectorAll don't need it.
  const result = await runtime.render({
    scriptTimeout: 0,
    evaluation: { expression, timeout },
    skipExtraction: true,
  });
  const value = result.evaluationResult as { error?: string } | T;
  if (value && typeof value === "object" && "error" in value && value.error) {
    throw new Error(`Evaluation failed: ${value.error}`);
  }
  return value as T;
}

export async function findFirstSelector(
  runtime: BrowserRuntime,
  selectors: string[],
): Promise<string | null> {
  return evaluate<string | null>(
    runtime,
    `
      const roots = [document];
      const visited = new Set();
      while (roots.length > 0) {
        const current = roots.shift();
        if (!current || visited.has(current)) continue;
        visited.add(current);
        for (const selector of ${JSON.stringify(selectors)}) {
          const match = current.querySelector?.(selector);
          if (match) return selector;
        }
        for (const node of Array.from(current.querySelectorAll?.("*") || [])) {
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
      }
      return null;
    `,
  );
}

export async function countAllMatching(
  runtime: BrowserRuntime,
  selectors: string[],
): Promise<{ selector: string; count: number } | null> {
  return evaluate<{ selector: string; count: number } | null>(
    runtime,
    `
      const selectors = ${JSON.stringify(selectors)};
      for (const sel of selectors) {
        try {
          const n = document.querySelectorAll(sel).length;
          if (n > 0) return { selector: sel, count: n };
        } catch (err) { /* skip invalid selectors */ }
      }
      return null;
    `,
  );
}

export async function readValue(runtime: BrowserRuntime, selector: string): Promise<string | null> {
  return evaluate<string | null>(
    runtime,
    `
      const roots = [document];
      const visited = new Set();
      while (roots.length > 0) {
        const current = roots.shift();
        if (!current || visited.has(current)) continue;
        visited.add(current);
        const match = current.querySelector?.(${JSON.stringify(selector)});
        if (match) return match.value ?? null;
        for (const node of Array.from(current.querySelectorAll?.("*") || [])) {
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
      }
      return null;
    `,
  );
}

export async function fillAndVerify(
  runtime: BrowserRuntime,
  selectors: string[],
  value: string,
): Promise<string> {
  const selector = await findFirstSelector(runtime, selectors);
  expect(selector, `Expected one of these selectors to exist: ${selectors.join(", ")}`).toBeTruthy();

  // skipExtraction:true: the click/fill actions don't need a returned
  // observation here — the caller only verifies the field value via
  // readValue() (a fresh evaluate) immediately afterward.
  await runtime.render({
    scriptTimeout: 0,
    action: { type: "click", selector: selector!, force: true },
    skipExtraction: true,
  });
  await runtime.render({
    scriptTimeout: 0,
    action: { type: "fill", selector: selector!, value, force: true },
    skipExtraction: true,
  });

  const currentValue = await readValue(runtime, selector!);
  expect(currentValue).toBe(value);
  return selector!;
}

export async function fillIfPresent(
  runtime: BrowserRuntime,
  selectors: string[],
  value: string,
): Promise<boolean> {
  const selector = await findFirstSelector(runtime, selectors);
  if (!selector) return false;
  await fillAndVerify(runtime, [selector], value);
  return true;
}

/**
 * Hard accessibility check for anti-bot site tests: the site MUST be
 * accessible (not blocked) AND must contain at least one of the
 * content-bearing selectors. Fails the test if either condition breaks.
 */
export async function expectAccessibleWithContent(
  site: LoadedSite,
  contentSelectors: string[],
  minMatchCount = 1,
): Promise<{ selector: string; count: number }> {
  expect(
    site.blocked,
    `Site ${site.finalUrl} hit anti-bot block (${loadAttemptSummary(site)})`,
  ).toBe(false);
  expect(site.status).toBe(200);

  const match = await countAllMatching(site.runtime, contentSelectors);
  expect(match, `None of these content selectors matched on ${site.finalUrl}: ${contentSelectors.join(", ")}`).not.toBeNull();
  expect(match!.count, `Expected ≥${minMatchCount} matches for "${match!.selector}" on ${site.finalUrl}, got ${match!.count}`).toBeGreaterThanOrEqual(minMatchCount);
  return match!;
}

export async function expectAccessibleWithContentOrKnownChallenge(
  site: LoadedSite,
  contentSelectors: string[],
  minMatchCount = 1,
): Promise<{ selector: string; count: number } | null> {
  if (site.blocked) {
    expect(hasStrongChallengeEvidence(site)).toBe(true);
    return null;
  }
  return expectAccessibleWithContent(site, contentSelectors, minMatchCount);
}

export function expectStrictlyAccessible(site: LoadedSite): boolean {
  expect(
    site.blocked,
    `Site ${site.finalUrl} hit anti-bot block (${loadAttemptSummary(site)})`,
  ).toBe(false);
  expect(site.status).toBe(200);
  expect(site.snapshot.title.length).toBeGreaterThan(0);
  expect(
    site.snapshot.links.length > 0 ||
      site.snapshot.forms.length > 0 ||
      site.snapshot.interactables.length > 0,
  ).toBe(true);
  return true;
}

function hasStrongChallengeEvidence(site: Pick<LoadedSite, "blocked" | "challengeType" | "diagnostics" | "challengeHandoff">): boolean {
  if (!site.blocked) return false;
  if (site.diagnostics?.challenge?.detected) return true;
  if (site.challengeType !== "none") return true;
  if (site.challengeHandoff?.handoff) return true;
  return false;
}

export function shouldStopSeedFallback(
  site: Pick<LoadedSite, "blocked" | "diagnostics" | "challengeHandoff">,
): boolean {
  if (!site.blocked) return false;
  const agentNext = site.diagnostics?.agentNext;
  const challenge = site.diagnostics?.challenge;
  const action = agentNext?.action ?? challenge?.recommendedAction;
  const retryable = agentNext?.retryable ?? challenge?.retryable;
  if (action === "backoff-retry" || retryable === true) return false;
  if (action === "human-handoff" && retryable === false) return true;
  if (challenge?.requiresHuman === true && challenge.retryable === false) return true;
  const handoff = site.challengeHandoff?.handoff as { kind?: unknown; required?: unknown } | undefined;
  return handoff?.required === true && handoff.kind === "human";
}

function uniqueNumbers(values: Array<number | undefined>): string {
  const unique = Array.from(new Set(values.filter((value): value is number => typeof value === "number")));
  unique.sort((a, b) => a - b);
  return unique.length > 0 ? unique.join(",") : "unknown";
}

function handoffSummary(handoff: LoadedSite["challengeHandoff"]): string {
  const payload = handoff?.handoff as {
    required?: unknown;
    kind?: unknown;
    visualIncluded?: unknown;
  } | undefined;
  if (!payload) return "handoff:none";
  return `handoff=required:${String(payload.required)}/kind:${String(payload.kind)}/visual:${String(payload.visualIncluded)}`;
}

export function loadAttemptSummary(site: Pick<LoadedSite, "status" | "blocked" | "challengeType" | "finalUrl" | "loadAttempts" | "challengeHandoff">): string {
  const attempts = site.loadAttempts && site.loadAttempts.length > 0
    ? site.loadAttempts
    : [{
      status: site.status,
      blocked: site.blocked,
      challengeType: site.challengeType,
      finalUrl: site.finalUrl,
      challengeHandoff: site.challengeHandoff,
    }];
  const latest = attempts[attempts.length - 1]!;
  return [
    `seeds=${uniqueNumbers(attempts.map((attempt) => attempt.seed))}`,
    `retries=${uniqueNumbers(attempts.map((attempt) => attempt.sameSessionRetry))}`,
    `count=${attempts.length}`,
    `status=${latest.status}`,
    `blocked=${latest.blocked}`,
    `challenge=${latest.challengeType}`,
    handoffSummary(latest.challengeHandoff),
    `finalUrl=${latest.finalUrl}`,
  ].join(" ");
}
