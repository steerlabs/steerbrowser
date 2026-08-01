# steer benchmark: steer vs headless Chromium vs Lightpanda vs plain GET

A reproducible benchmark that answers the question steer exists to answer:
**can a lean native engine give an agent what a real browser sees, at curl
pricing?**

It renders a large set of real websites with the engines below, measures cost
(latency, memory, CPU) the same way for each, and scores content accuracy
against a real browser.

## Engines compared

| engine | what it is | runs JS? |
|---|---|---|
| `curl` | the host's actual curl executable, following redirects and decoding compression, then HTML→text. This is the no-JavaScript command-line baseline. | no |
| `get` | optional Node HTTP `GET` + HTML→text compatibility lane. Run it explicitly with `--only`; it is not in the default four-engine comparison. | no |
| `chromium` | real headless Chromium via Playwright. Supplies both matched rendered-DOM ground truth and human-visible `body.innerText`. | yes |
| `steer` | our native engine via `POST /browse` (full rendered DOM / `outerHTML` by default; markdown/text opt-in). | yes |
| `lightpanda` | [Lightpanda](https://github.com/lightpanda-io/browser) (open-source Zig headless browser: V8 + netsurf DOM, no rendering engine) via its CDP server, driven with the same playwright-core client as `chromium`. Its rendered `outerHTML` is stripped to text exactly like steer's. Note: it always identifies as `Lightpanda/1.0` (impersonating a browser UA is forbidden by its CLI — Web Bot Auth philosophy), so bot-walled sites may block it at the header level. Binary expected at `vendor/lightpanda-aarch64-macos` (`gh release download --repo lightpanda-io/browser --pattern 'lightpanda-aarch64-macos'`). | yes |

## Metrics

Cost is measured across each engine's process tree so Chromium's many helper
processes are included:
- **latency** — median warm wall-time (ms).
- **peak RSS** — peak resident memory of the live process tree (MB).
- **CPU** — cumulative CPU seconds from the root and all observed children,
  retaining the last counter for children that exit during the run.

Content accuracy, scored against Chromium's matched `outerHTML`→text render:
- **content recall** — fraction of Chromium's unique tokens that the engine
  also captured.
- **content precision / F1** — penalizes extra hidden, duplicate, or template
  DOM that recall alone would reward.
- **token-weighted recall / F1** — weights each task by its Chromium token
  count, alongside the macro score that weights every site equally.
- **human-visible token coverage** — candidate DOM-token recall against
  Chromium `body.innerText`. This answers "did the candidate contain the words
  a human sees?" but is deliberately recall-only: hidden candidate DOM can
  inflate it, so it is not presented as matched visible extraction.
- **bigram similarity** — word-bigram Jaccard overlap with the Chromium
  text (order- and length-robust).
- **fact recall** — fraction of hand-listed must-have facts present.
- **success** — fraction of repeated navigations that returned usable content;
  a detected challenge/interstitial is unsuccessful even when its HTTP status
  is 200.

Chromium is 1.0 on accuracy by definition (it is the ground truth). steer's
goal is to sit as close to 1.0 as possible while costing orders of magnitude
less; GET's accuracy shows how much of the page only exists after JS runs.

## Methodology / best practices

- **Warm, steady-state.** Each engine runs once un-measured (warmup) before
  timed iterations, so DNS/TLS/daemon caches are hot and we measure steady
  state, not first-touch.
- **Multiple iterations.** Latency is the median of `--iterations` timed
  runs (default 3); every paired iteration with a valid Chromium render is
  included in accuracy and success scoring.
- **Interleaved per task.** All engines run the same task back-to-back
  before moving on. Their order is seeded-randomized per iteration so one
  engine does not systematically receive the earliest page variant.
- **Matched extraction, explicitly asymmetric readiness.** All three clients
  request DOMContentLoaded plus a bounded 1.2-second settle and are scored on
  rendered `outerHTML` through the same HTML→text function. Steer's `/browse`
  workflow additionally performs its adaptive agent hydration settle. That
  can improve completeness and costs latency, so these are agent-workflow
  results—not a pure engine-core speed comparison. We do not subtract either
  settle after the fact or compare Chromium `innerText` to hidden candidate
  DOM.
- **Valid ground truth only.** Failed or empty Chromium responses are excluded
  from accuracy; a status-405 error page is not treated as human ground truth.
- **Same measurement for all.** Every engine's peak RSS is the summed live
  process tree (Chromium via its unique `--user-data-dir`, steer via its port,
  `get` runs in-process so its engine cost is ~0 — reported as such). Process
  snapshots are asynchronous and do not synchronously pause the request/CDP
  client. CPU retains counters for child processes observed before they exit;
  helpers whose entire lifetime falls between samples remain a measurement
  limit.
- **Two ground-truth surfaces.** Chromium `outerHTML`→text supports fair DOM
  recall/precision/F1. Chromium `body.innerText` separately supports
  human-visible token coverage. `outerHTML` is never labeled "what a human
  sees."
- **Honest framing.** This is not a "steer wins" harness — Chromium is by
  construction the most accurate, and GET is by construction the cheapest.
  The interesting result is steer's *position* on the cost/accuracy frontier.

> **Run on a quiet machine.** Background load (other processes, builds,
> agents) invalidates the latency/RSS/CPU numbers. Accuracy is unaffected.

## Running it

```bash
cd bench
npm install                      # installs playwright-core (no browser download)
# Uses your system Google Chrome by default; override with --chrome <path>.
node run.mjs                     # full task set, 3 iterations/engine
node report.mjs                  # results/run.json -> results/report.md
```

Useful flags:
```bash
node run.mjs --tasks example,react-dev,bbc-news   # subset
node run.mjs --iterations 5                        # more timed runs
node run.mjs --only curl,steer                     # skip chromium (no ground truth then)
node run.mjs --only curl,chromium,steer            # skip lightpanda
node run.mjs --chrome "/path/to/Chromium"          # explicit browser
node run.mjs --seed 20260725                       # reproducible engine order
```

Companion benches:
```bash
node startup-throughput.mjs        # 100 pages + 10 warmups by default
node http-cache-ab.mjs             # hermetic ABBA enabled/disabled HTTP-cache A/B
node interaction/harness.mjs --engines chromium,steer,lightpanda   # can it OPERATE components?
```

`http-cache-ab.mjs` launches fresh persistent-CDP Steer processes against two
loopback origins. It verifies exact DOM/content/action parity, same- and
cross-origin parser resources, static/dynamic module execution, delayed fetches,
Resource Timing redaction/provenance, cache modes, reload,
cache clearing/disabling, CDP cache provenance, independent byte- and
entry-eviction corpora, repeated large-body hits, origin-request reduction, and
cold/warm CPU/RSS guardrails. Fresh processes run in alternating order (three
lane pairs by default) to reduce first-run and thermal bias. It writes
`results/http-cache-ab.json` and exits nonzero on any regression. Override the
release binary with `--steer <path>` or use `--lane-pairs 1` for a quicker
diagnostic pass.

`startup-throughput.mjs` reports separate static and scripted cold-start
p50/p95 series, plus per-page p50/p95 and no-sampler wall throughput. Both cold
series include supported service readiness; `steer serve` prepares its reusable
V8 startup snapshot before request admission. Scripted cold start additionally
requires the full generated DOM. Direct scriptless startup remains separately
measured by `lifecycle.mjs`. RSS/CPU are collected in a separate, equally sized
resource pass, so process inspection cannot inflate the primary timing.
The deterministic client-rendered fixture validates every generated record and
a checksum; merely emitting a `RENDER_COMPLETE` substring does not pass.
Lightpanda is reported in both persistent-isolate and fresh-CDP-connection
modes. The latter is the isolation-matched control for stateless Steer
`/browse`; the former is Lightpanda's maximum-throughput lane.

### Protocol and output asymmetry

Accuracy uses the same content surface, but the timed client workflows are not
identical protocols:

- Steer's benchmark request uses `compact: true`: it returns the same rendered
  `content`, navigation metadata, and challenge result while omitting the rich
  semantic observation and `agentNext` projections that this fixture does not
  consume.
- Chromium and Lightpanda navigate over CDP, then issue a separate
  `Runtime.evaluate` for `outerHTML`. Playwright does not expose comparable CDP
  wire-byte totals.

The startup benchmark therefore reports rendered-content bytes for all engines
and full-agent-response bytes only for Steer. Treat end-to-end latency as the
real supported client workflow, not as an assertion that REST and CDP have
identical framing or payload cost.

## Files

- `tasks.mjs` — the real-world task set (static, docs, SPAs, news, e-commerce,
  code hosts, heavy specs, international, raw data).
- `engines.mjs` — the four engine adapters.
- `metrics.mjs` — process-tree RSS/CPU sampling and accuracy scoring.
- `run.mjs` — the runner (produces `results/run.json`).
- `report.mjs` — aggregates into `results/report.md`.
