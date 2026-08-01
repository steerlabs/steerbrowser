#!/usr/bin/env bash
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_DIR="$ROOT_DIR/native"

export STEER_SMOKE_FIXTURE_CONCURRENCY="${STEER_SMOKE_FIXTURE_CONCURRENCY:-4}"
export STEER_SMOKE_LIVE_CONCURRENCY="${STEER_SMOKE_LIVE_CONCURRENCY:-1}"
export STEER_NATIVE_SMOKE_FIXTURE_CONCURRENCY="${STEER_NATIVE_SMOKE_FIXTURE_CONCURRENCY:-3}"
export STEER_NATIVE_SMOKE_LIVE_CONCURRENCY="${STEER_NATIVE_SMOKE_LIVE_CONCURRENCY:-1}"

NODE_PID=""

cleanup() {
  if [[ -n "${NODE_PID}" ]] && kill -0 "${NODE_PID}" 2>/dev/null; then
    kill "${NODE_PID}" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

run_node_lane() {
  cd "$ROOT_DIR" || exit 1
  mise exec -- npx tsc --noEmit &&
    mise exec -- npx vitest run
}

run_rust_lane() {
  cd "$NATIVE_DIR" || exit 1
  source "$HOME/.cargo/env"
  cargo test --workspace &&
    cargo clippy --workspace --all-targets -- -D warnings
}

start_seconds=$SECONDS

echo "[verify] root: $ROOT_DIR"
echo "[verify] node lane: tsc -> vitest"
echo "[verify] rust lane: cargo test -> cargo clippy"
echo "[verify] smoke concurrency: ts fixtures=${STEER_SMOKE_FIXTURE_CONCURRENCY}, ts live=${STEER_SMOKE_LIVE_CONCURRENCY}, native fixtures=${STEER_NATIVE_SMOKE_FIXTURE_CONCURRENCY}, native live=${STEER_NATIVE_SMOKE_LIVE_CONCURRENCY}"

run_node_lane &
NODE_PID=$!

rust_status=0
node_status=0

run_rust_lane || rust_status=$?

if (( rust_status != 0 )); then
  cleanup
  wait "${NODE_PID}" 2>/dev/null || true
  exit "${rust_status}"
fi

wait "${NODE_PID}" || node_status=$?

if (( node_status != 0 )); then
  exit "${node_status}"
fi

elapsed=$((SECONDS - start_seconds))
echo "[verify] all checks passed in ${elapsed}s"
