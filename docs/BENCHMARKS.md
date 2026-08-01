# Benchmarks

SteerBrowser benchmarks should exercise the native Rust runtime and the agent loop directly. Avoid the legacy TypeScript renderer scripts for release decisions.

## Native Agent Loop

Run a hermetic synthetic search-results benchmark:

```sh
npm run bench:native -- --products 120 --iterations 5
```

This builds and runs `steer-engine`'s `agent_loop_bench` example. It reports JSON timings in microseconds for:

- cold load plus full observation
- cheap `agent_state`
- ultra-cheap `agent_next_step`
- cheap `session_state` with embedded `agentNext`
- V8 `runtime.evaluate`
- `act_without_observation`
- final full observation

The page is generated in memory and no browser, Node runtime server, network fixture, visual capture, or disk cache is required.

## Criterion Baseline

Run the native Criterion suite:

```sh
npm run bench:native:criterion
```

Alongside DOM/CSS/layout/render pipeline benches, the suite includes the
agent-loop hot path on a synthetic 120-product search page:

- `agent_state_120_products_limit_24`
- `agent_next_step_120_products`
- `agent_eval_result_count_120_products`
- `agent_act_fill_without_observation`
- `agent_observe_120_products`

The cheap-state and no-observation benches are the ones to watch most closely.
They represent the path an LLM agent should use repeatedly; full observation
and pixel capture should stay opt-in.

## Publication gate

Local benchmark output is diagnostic evidence, not a marketing claim.
`bench/evidence/publication.json` is the only artifact intended to authorize
public SteerBrowser-versus-Chromium numbers. It remains `pending` until an
independently reviewed run pins the exact engine binary, a versioned harness
manifest and every file it executes, engine and harness commits, Chromium
executable identity, page set, hardware, raw result hash, and at least five raw
samples per metric. Approved paths must remain inside dedicated evidence
directories; the verifier rejects missing files, traversal, and symlink
escapes, then hashes the actual bytes before accepting a publication.

Validate the checked-in publication state with:

```sh
npm run verify:benchmark-evidence
```

The native release workflow runs this validation and verifies the target,
credential-isolation, local-default, explicit-server, and removed-command
contract against each exact packaged `steer` binary before it is attached to a
release.
