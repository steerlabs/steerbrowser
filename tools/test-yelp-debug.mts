import {
  DEFAULT_CAPTURE_PATH,
  YELP_URL,
  captureYelpLive,
  captureYelpFromOracle,
  replayCapturedYelp,
} from "./debug/_yelp-runtime-common.mts";

function argValue(name: string): string | null {
  const prefix = `${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

const runs = Math.max(1, Number(argValue("--runs") ?? "1"));
const forceCapture = process.argv.includes("--force-capture");
const source = argValue("--source") ?? "live";

const summaries: Array<Record<string, unknown>> = [];
let failed = false;

for (let run = 0; run < runs; run += 1) {
  const startedAt = Date.now();
  const capture = source === "oracle"
    ? await captureYelpFromOracle({
      capturePath: DEFAULT_CAPTURE_PATH,
      force: forceCapture,
      timeoutMs: 90_000,
    })
    : await captureYelpLive({
      timeoutMs: 30_000,
    });

  const captureLooksUsable =
    capture.responseStatus === 200 &&
    capture.responseHtmlLength >= 10_000 &&
    (capture.markers?.hasSerp || capture.markers?.hasBusinessName || capture.markers?.hasPizza);

  if (!captureLooksUsable) {
    failed = true;
    const summary = {
      run,
      ok: false,
      source,
      wallMs: Date.now() - startedAt,
      captureUrl: capture.finalUrl,
      captureStatus: capture.responseStatus,
      captureHtmlLength: capture.responseHtmlLength,
      title: "title" in capture ? capture.title : "",
      readyState: "readyState" in capture ? capture.readyState : "capture-only",
      bodyTextPrefix: capture.bodyTextSnippet,
      markers: capture.markers,
      challengeSolved: "challengeSolved" in capture ? capture.challengeSolved : undefined,
      initialChallengeType: "initialChallengeType" in capture ? capture.initialChallengeType : undefined,
      finalChallengeType: "finalChallengeType" in capture ? capture.finalChallengeType : undefined,
      documentSource: "documentSource" in capture ? capture.documentSource : undefined,
    };
    summaries.push(summary);
    console.log(JSON.stringify(summary, null, 2));
    continue;
  }

  const replay = await replayCapturedYelp(capture, {
    loadTimeoutMs: 30_000,
    renderCycles: 3,
    renderTimeoutMs: 8_000,
    cyclePauseMs: 250,
  });
  const cycle = replay.cycles.find((entry) => entry.hasBusinessName || entry.bizHrefCount >= 10) ?? replay.cycles[0];
  const ok = Boolean(cycle?.hasBusinessName || (cycle?.bizHrefCount ?? 0) >= 10 || cycle?.firstBizHref);
  failed ||= !ok;

  const summary = {
    run,
    ok,
    source,
    wallMs: Date.now() - startedAt,
    captureUrl: capture.finalUrl,
    captureStatus: capture.responseStatus,
    captureHtmlLength: capture.responseHtmlLength,
    title: cycle?.title ?? "",
    readyState: cycle?.readyState ?? "unknown",
    bizHrefCount: cycle?.bizHrefCount ?? 0,
    firstBizHref: cycle?.firstBizHref ?? null,
    hasBusinessName: cycle?.hasBusinessName ?? false,
    bodyTextPrefix: cycle?.bodyTextPrefix ?? "",
    hydration: replay.hydration,
    challengeSolved: "challengeSolved" in capture ? capture.challengeSolved : undefined,
    initialChallengeType: "initialChallengeType" in capture ? capture.initialChallengeType : undefined,
    finalChallengeType: "finalChallengeType" in capture ? capture.finalChallengeType : undefined,
    documentSource: "documentSource" in capture ? capture.documentSource : undefined,
  };
  summaries.push(summary);
  console.log(JSON.stringify(summary, null, 2));
}

if (failed) {
  process.exit(1);
}

console.log(JSON.stringify({
  ok: true,
  runs,
  target: YELP_URL,
  source,
  capturePath: DEFAULT_CAPTURE_PATH,
}, null, 2));
