# Steer Browser dashboard

A local session monitor for the steerbrowser native engine: live
session views, agent guidance, network activity, metrics pulse, and an
activity feed — all from the engine's own REST surface.

Zero dependencies. No build step.

## Quick start

```bash
# 1. Have the engine running (either of):
npm run native:run                               # cargo run `steer serve` on :8788
native/target/release/steer serve --port 8788    # prebuilt binary

# 2. Start the dashboard:
node tools/dashboard/server.mjs

# then open http://127.0.0.1:7878
```

Or let the dashboard manage the engine for you (uses the prebuilt release binary):

```bash
node tools/dashboard/server.mjs --launch --open
```

## Options

| Flag | Env | Default | Meaning |
| --- | --- | --- | --- |
| `--port` | `STEER_DECK_PORT` | `7878` | Dashboard port (auto-bumps if busy) |
| `--host` | `STEER_DECK_HOST` | `127.0.0.1` | Bind host |
| `--steer-url` | `STEER_URL` | `http://127.0.0.1:8788` | Engine base URL |
| `--token` | `STEER_TOKEN` / `STEER_API_TOKEN` | — | Bearer token for the engine |
| `--poll-ms` | `STEER_DECK_POLL_MS` | `1000` | Engine poll interval |
| `--launch` | `STEER_DECK_LAUNCH=1` | off | Spawn the engine if not running |
| `--open` | — | off | Open the dashboard in your browser |

## What you get

- Sessions board with live-rendering thumbnails (the engine's
  `multipart/x-mixed-replace` view stream), agent-next and challenge badges.
- Session drawer: live view, navigate/back/forward/screenshot/destroy, agent
  state, network log, console diagnostics.
- Pulse panel: live-session sparkline, action/challenge distributions,
  lifecycle counters.
- Activity feed derived from engine state changes (sessions opened/closed,
  navigations, challenges detected/cleared, agent action changes).
- Engine log tail when the dashboard launched the engine.

See `CONTRACT.md` for the full API surface and design spec.
