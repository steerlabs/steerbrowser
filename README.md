# SteerBrowser

SteerBrowser is a native browser runtime for AI agents. It executes JavaScript,
maintains live page state, lays out and paints pages in software, exposes browser
automation protocols, and returns rendered content through a single Rust binary.

The project optimizes for a strict combination of content completeness,
interaction correctness, browser-observable compatibility, and bounded CPU and
memory use. Performance changes are accepted only with correctness and resource
parity evidence; see [the performance safety contract](docs/performance-safety.md).

> **Project status:** SteerBrowser is under active development. The web platform
> is large and continuously changing, so no browser can honestly promise that
> every site or anti-automation system will behave identically. Compatibility is
> tracked with deterministic conformance tests, interaction suites, browser
> oracle comparisons, and supplemental live-site probes.

## Quick start

The repository pins Rust 1.94.1. The JavaScript verification tools support Node
20.19+, 22.13+, or 24+ and npm 10+.

```bash
npm ci --ignore-scripts
npm run native:build
native/target/release/steer fetch https://example.com --format markdown
```

For a persistent local server and stateful sessions:

```bash
npm run native:run

# In another terminal:
native/target/release/steer open https://example.com
native/target/release/steer click <session-id> 'a'
native/target/release/steer close <session-id>
```

`steer serve` binds to `127.0.0.1` by default. If you expose it on another
interface, set `STEER_API_TOKEN` (or scoped `STEER_API_TOKENS`) and place it
behind an authenticated, isolated service boundary. Pages and extracted content
are untrusted input.

Release binaries can also be installed with the checksum-verifying installer:

```bash
curl --proto '=https' --tlsv1.2 -fsSL \
  https://raw.githubusercontent.com/steerlabs/steerbrowser/main/install.sh | sh
```

Review scripts before piping them to a shell. Release assets include a SHA-256
manifest and build-provenance attestations.

The installer prints a separate command for adding the SteerBrowser skill to
detected coding agents. To opt into that step during binary installation, run:

```bash
curl --proto '=https' --tlsv1.2 -fsSL \
  https://raw.githubusercontent.com/steerlabs/steerbrowser/main/install.sh | \
  STEER_INSTALL_SKILL=1 sh
```

Skill installation requires `npx`; installing and running the `steer` binary
does not require Node.js.

## Build and test

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run check:repository
npm run native:test
```

The full native CI additionally runs formatting, strict Clippy, documentation,
locked dependency audits, conformance smoke suites, package-contract checks, and
CPU/RSS/content A/B gates. Live-site checks are useful signals but are not a
deterministic substitute for hermetic tests.

## Architecture

- `native/steer-engine`: resident page lifecycle and browser orchestration.
- `native/steer-dom`, `steer-css`, `steer-layout`, `steer-paint`, `steer-render`:
  DOM, style, geometry, scene construction, and software rendering.
- `native/steer-js`: JavaScript runtime integration.
- `native/steer-tls`, `steer-h2`, `steer-http1`, `steer-http`: browser-shaped
  network stack and connection reuse.
- `native/steer-server`: HTTP, SABP, and CDP-compatible service surfaces.
- `native/steer-cli`: the `steer` command-line interface.
- `src`, `tools`, `bench`, and `conformance`: contracts, regression harnesses,
  browser-oracle tooling, and reproducible evidence.

The compatibility contract is documented in
[docs/STEER_NATIVE_COMPATIBILITY.md](docs/STEER_NATIVE_COMPATIBILITY.md). Current
benchmark methodology and evidence live in [docs/BENCHMARKS.md](docs/BENCHMARKS.md)
and `bench/evidence/`. See [ARCHITECTURE.md](ARCHITECTURE.md) for the full process
and engine design and [SETUP.md](SETUP.md) for deployment and protocol setup.

## Security and responsible use

Read [SECURITY.md](SECURITY.md) before deploying the server or reporting a
vulnerability. SteerBrowser is intended for authorized browsing and automation.
Users are responsible for complying with applicable law, site terms, access
controls, and rate limits. Do not use it to evade authorization or access data
you are not permitted to access.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Compatibility, interaction, CPU, and
memory behavior are product contracts: changes to hot paths or web-visible
behavior need focused regression tests and comparative evidence.

## License

SteerBrowser-authored code is available under the [MIT License](LICENSE).
Vendored components and bundled assets retain their upstream licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
