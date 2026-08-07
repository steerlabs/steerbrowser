# SteerBrowser setup

SteerBrowser ships as one native binary named `steer`. It does not require
Chromium, Node.js, a display server, or a GPU at runtime.

## Build from source

Prerequisites:

- Rust 1.94.1 (also pinned by `native/rust-toolchain.toml`)
- the platform C/C++ build tools required by `rusty_v8`
- Node.js 20.19+ and npm 10+ only for the TypeScript integration tests and
  benchmark harnesses

Build the optimized binary:

```bash
cd native
cargo build --release --locked -p steer-cli
./target/release/steer --help
```

The package is called `steer-cli`, but its executable is intentionally named
`steer`.

## Install a release artifact

On Linux x86-64 or Apple Silicon macOS, the installer downloads the matching
GitHub Release artifact and verifies it against that release's SHA-256
manifest before placing `steer` in `${HOME}/.local/bin`:

```bash
curl -fsSL https://raw.githubusercontent.com/steerlabs/steerbrowser/main/install.sh | sh
```

Set `STEER_INSTALL_DIR` to choose another destination, or
`STEER_VERSION=v1.2.3` to pin an exact release.

By default, the installer prints an optional command that adds the
`steerbrowser` skill to detected coding agents through the open `skills` CLI.
Set `STEER_INSTALL_SKILL=1` to run that step as part of installation:

```bash
curl -fsSL https://raw.githubusercontent.com/steerlabs/steerbrowser/main/install.sh | \
  STEER_INSTALL_SKILL=1 sh
```

This opt-in step requires `npx`. The SteerBrowser binary remains standalone and
does not require Node.js at runtime.

Published release binaries also carry GitHub build-provenance attestations.
After downloading an artifact, GitHub CLI users can verify both its identity
and repository of origin:

```bash
gh attestation verify steer-linux-x86_64 --repo steerlabs/steerbrowser
```

For manual installation, the native release workflow publishes executable
artifacts named:

- `steer-linux-x86_64`
- `steer-macos-aarch64`
- `steer-windows-x86_64.exe`

Download the matching file from the repository's GitHub Release, rename it to
`steer` (`steer.exe` on Windows), make it executable on Unix, and place it on
`PATH`:

```bash
mv steer-linux-x86_64 steer
chmod +x steer
install -m 0755 steer /usr/local/bin/steer
```

The release job smoke-tests the exact artifact with `--help` before publishing
it. Linux artifacts currently target glibc; use the supplied Debian image for a
portable container deployment.

## Command modes

The default user experience is direct and one-shot:

```bash
steer fetch https://example.com --format markdown
```

This runs the browser engine inside that process and exits when the result has
been printed. It does not open a port or leave a hidden background process
running.

Use the explicit persistent mode when an agent needs sessions, CDP, SABP, REST,
or a warm shared browser service:

```bash
steer serve
```

The server binds `127.0.0.1:8788` by default. Stateful CLI commands connect to
that address:

```bash
steer open https://example.com
steer click <session-id> "a"
steer read <session-id>
steer close <session-id>
```

Set `STEER_URL` to use an already-running local or self-hosted server. It also
makes `fetch` use that service instead of its direct in-process path:

```bash
STEER_URL=http://127.0.0.1:8788 steer fetch https://example.com
```

SteerBrowser never auto-starts a server. If a stateful command cannot reach one,
it tells the caller to run `steer serve` or set `STEER_URL`.

## Cloud

Local execution remains the default even when `STEER_API_KEY` is present.
Select SteerBrowser Cloud explicitly for one command:

```bash
STEER_API_KEY=sk_live_... steer fetch https://example.com \
  --format markdown --cloud
```

To make Cloud the default in a project or agent environment:

```bash
export STEER_TARGET=cloud
export STEER_API_KEY=sk_live_...
steer fetch https://example.com --format markdown
```

Use `--local` to override that environment for one command. `--cloud` and
`--local` have the highest precedence; without either flag, `STEER_TARGET`
selects `local` or `cloud`. `STEER_URL` selects an explicit custom endpoint and
cannot be combined with `STEER_TARGET`. For a protected custom endpoint, use
`STEER_TOKEN`; `STEER_API_KEY` is sent only to the official Cloud target so a
Cloud credential cannot leak to an arbitrary URL.

Cloud implements the same REST contract as `steer serve`, so `fetch`, `open`,
`goto`, `click`, `fill`, `eval`, `read`, and `close` do not gain a second set of
cloud-only commands. Credentials authenticate a selected target; they never
silently change where a command runs.

`steer serve` prepares a pristine V8 startup snapshot once, before accepting
browser work, so later JavaScript page realms start quickly without sharing
cookies, DOM, time, entropy, or other page state. Set
`STEER_DISABLE_STARTUP_SNAPSHOT=1` only as an operational fallback; direct
one-shot commands already use the lower-overhead code-cache path.

## Docker and Linux sandboxes

Build and run the native image:

```bash
docker build -f Dockerfile.native -t steerbrowser .
docker run --rm \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:8788:8788 \
  steerbrowser
```

The image runs as the unprivileged `steer` user and explicitly starts:

```bash
steer serve --host 0.0.0.0 --port 8788
```

Binding the server to all interfaces *inside* its network namespace lets Docker
forward traffic to it. Publishing with `127.0.0.1:` keeps it local to the host.
Do not use `-p 8788:8788` on an untrusted network without authentication.

To expose a self-hosted server, set a strong server token and terminate TLS in
front of the container:

```bash
export STEER_API_TOKEN="$(openssl rand -hex 32)"
docker run --rm \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -e STEER_API_TOKEN \
  -p 8788:8788 \
  steerbrowser
```

Remote CLI clients select that endpoint explicitly and use the corresponding
client-side token variable:

```bash
STEER_URL=https://steer.example.com \
STEER_TOKEN="${STEER_API_TOKEN}" \
steer open https://example.com
```

`STEER_API_TOKEN` protects the server; `STEER_TOKEN` authenticates a client to
a custom server. Bearer tokens must not be sent over plain HTTP outside a
trusted localhost or private-network boundary.

Native clients do not need CORS. Browser-originated control requests are
restricted to the exact loopback server origin by default, which prevents a
random webpage from driving a local Steer process. To host a separate trusted
dashboard, explicitly allow its origin:

```bash
export STEER_ALLOWED_ORIGINS=https://dashboard.example.com
```

Comma-separated exact origins are supported. If a trusted reverse proxy
overwrites `CF-Connecting-IP` / `X-Forwarded-For` and `Forwarded` /
`X-Forwarded-Proto`, set `STEER_TRUST_PROXY_HEADERS=1`. Steer then uses the
forwarded client IP for rate limits and the forwarded scheme for exact-origin
checks. Otherwise it uses the socket peer, assumes the native server's direct
HTTP scheme, and ignores caller-supplied forwarding headers.

An engine process is one browser trust domain, not a multi-tenant security
boundary. Its sessions intentionally share browser-level state and CDP can
upload local files, choose download directories, and evaluate JavaScript. A
hosted service must give each mutually untrusted tenant/job its own ephemeral
worker, authenticate at an outer gateway, and place no gateway or control-plane
secrets inside that worker. Run the worker with a read-only root filesystem,
bounded temporary/upload storage, CPU/memory/process limits, and an egress
policy that blocks metadata, loopback, and control-plane networks. Enforce
private-network policy outside the engine on every DNS result and redirect;
an in-browser URL blacklist is neither sufficient nor compatible with normal
public websites.

The same image can run on GPU-less Linux hosts and sandbox platforms such as
Daytona. Rendering, layout, hit testing, Canvas, and screenshots are performed
in software.

For a one-shot sandbox job, invoke the binary directly instead of starting the
server:

```bash
docker run --rm \
  --memory=1g --cpus=1 \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  --cap-drop=ALL --security-opt=no-new-privileges \
  steerbrowser \
  steer fetch https://example.com --format markdown
```

Memory is workload-dependent. On Linux, each V8 isolate automatically derives
its heap policy from a finite cgroup limit while reserving memory for the Rust
DOM, styles, layout, decoded resources, network buffers, thread stacks, and
emergency unwinding. Unconstrained hosts and limits of at least 1,216 MiB keep
the regular 64 MiB initial, 768 MiB soft, and 1,024 MiB hard policy; a 512 MiB
cgroup uses 64, 288, and 352 MiB respectively. There is no heap-limit
environment variable to configure.

The cgroup-aware policy prevents the normal JS heap from assuming more memory
than the sandbox provides, but V8 parser/compiler work and external
`ArrayBuffer` storage can still allocate outside that heap. A 512 MiB sandbox
is therefore a measured tiny profile for single-page jobs, not a promise that
every heavy SPA fits. Use at least 1.25 GiB per active browser for broad
compatibility; 2 GiB is the safer general default. On providers with 1, 4, and
8 GiB tiers, choose 4 GiB for unrestricted workloads. For persistent
constrained services, keep concurrency at one initially, lower
`STEER_MAX_SESSIONS`, shorten `STEER_SESSION_IDLE_TTL_SECS`, and measure
whole-process `memory.peak`.

Large-page DOM mirroring defaults to the same 150,000-node ceiling used to admit
a document into V8, with a 32 MiB budget for the complete serialized HTML
projection, including script contents. Hosts can override
these full-snapshot bounds with `STEER_MAX_SYNC_DOM_NODES` and
`STEER_MAX_SYNC_HTML_KB`. Exceeding them does not terminate JavaScript:
agent state reports a stale/degraded engine projection and runtime evaluate/CDP
continues against the live page.

## Verify

Run native checks:

```bash
cd native
cargo check --workspace --locked
cargo test --workspace --locked --lib --bins --tests
RUSTDOCFLAGS="-D warnings" cargo doc --workspace --locked --no-deps
```

The explicit test targets keep doctests out of the test process; documentation
is checked separately so macOS does not hang while `cargo test` drives rustdoc.
When running the deliberately deep child-frame CDP fixtures individually,
`RUST_MIN_STACK=16777216` may still be useful for the test thread. Production
browser processes do not require that environment variable.

Run the deterministic integration guards:

```bash
npm ci --ignore-scripts
npm run test:guards
```

Run the lifecycle benchmark:

```bash
cd bench
npm ci --ignore-scripts
npm run bench:lifecycle
```

Live-site suites are network-, CDN-, certificate-store-, geography-, and
IP-reputation-dependent. Run them as explicit audits:

```bash
npm run test:fsv:focused
npm run test:antibot
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the process model and
[docs/SABP.md](docs/SABP.md) for the agent-native persistent protocol.
