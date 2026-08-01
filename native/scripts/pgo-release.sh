#!/usr/bin/env bash
# Optional PGO rebuild of steer-cli for local/CI experiments.
# Default shipped profile is fat LTO without PGO (see docs/native-release-build.md).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROF_DIR="${STEER_PGO_PROF_DIR:-/tmp/steer-pgo-prof}"
PROFDATA="${STEER_PGO_PROFDATA:-/tmp/steer-pgo.profdata}"
PORT="${STEER_PGO_PORT:-8956}"
TRAIN_PASSES="${STEER_PGO_TRAIN_PASSES:-2}"

rustup component add llvm-tools-preview >/dev/null
PROFDATA_BIN="$(rustc --print sysroot)/lib/rustlib/$(rustc -vV | awk '/^host:/{print $2}')/bin/llvm-profdata"
if [[ ! -x "$PROFDATA_BIN" ]]; then
  echo "llvm-profdata not found at $PROFDATA_BIN" >&2
  exit 1
fi

URLS=(
  "https://html.spec.whatwg.org/"
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods"
  "https://apnews.com/"
  "https://www.nytimes.com/"
  "https://www.theguardian.com/international"
  "https://github.com/vercel/next.js"
  "https://react.dev/"
  "https://en.wikipedia.org/wiki/Large_language_model"
  "https://example.com"
  "https://example.org"
  "https://httpbin.org/html"
  "https://www.w3.org/"
  "https://news.ycombinator.com/"
)

kill_port() {
  local pid
  pid="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | head -1 || true)"
  if [[ -n "${pid:-}" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    sleep 1
    kill -9 "$pid" 2>/dev/null || true
  fi
}

browse() {
  curl -sf -X POST "http://127.0.0.1:${PORT}/browse" \
    -H 'content-type: application/json' \
    -d "{\"url\":\"$1\",\"output\":\"markdown\",\"timeoutMs\":60000}" \
    --max-time 90 -o /dev/null
}

echo "[pgo] instrumented build → $PROF_DIR"
rm -rf "$PROF_DIR" "$PROFDATA"
mkdir -p "$PROF_DIR"
RUSTFLAGS="-Cprofile-generate=${PROF_DIR}" cargo build --release -p steer-cli

kill_port
export LLVM_PROFILE_FILE="${PROF_DIR}/steer-%p.profraw"
./target/release/steer serve --host 127.0.0.1 --port "$PORT" >/tmp/steer-pgo-train.log 2>&1 &
DPID=$!
trap 'kill -TERM "$DPID" 2>/dev/null || true; kill_port' EXIT

for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null

echo "[pgo] training ($TRAIN_PASSES passes + light extras)"
for _ in $(seq 1 "$TRAIN_PASSES"); do
  for u in "${URLS[@]}"; do browse "$u" || true; done
done
for u in "https://example.com" "https://example.org" "https://www.w3.org/" "https://react.dev/"; do
  browse "$u" || true
done

echo "[pgo] flushing profiles (SIGTERM)"
kill -TERM "$DPID"
for _ in $(seq 1 30); do
  kill -0 "$DPID" 2>/dev/null || break
  sleep 0.5
done
kill -9 "$DPID" 2>/dev/null || true
trap - EXIT
kill_port

"$PROFDATA_BIN" merge -o "$PROFDATA" "$PROF_DIR"
echo "[pgo] optimized build using $PROFDATA"
RUSTFLAGS="-Cprofile-use=${PROFDATA} -Cllvm-args=-pgo-warn-missing-function" \
  cargo build --release -p steer-cli
echo "[pgo] done → $ROOT/target/release/steer"
