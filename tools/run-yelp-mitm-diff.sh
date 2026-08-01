#!/usr/bin/env bash
# One-shot orchestrator for the Yelp /search mitm diff workflow.
# Spawns mitmdump in the background, runs each capture script, diffs.
#
# Usage:
#   1. brew install mitmproxy
#   2. Run mitmdump once to generate ~/.mitmproxy/mitmproxy-ca-cert.pem
#   3. sudo security add-trusted-cert -d -r trustRoot \\
#        -k /Library/Keychains/System.keychain \\
#        ~/.mitmproxy/mitmproxy-ca-cert.pem
#   4. bash tools/run-yelp-mitm-diff.sh
set -u

cd "$(dirname "$0")/.."

if ! command -v mitmdump >/dev/null 2>&1; then
  echo "error: mitmdump not found. Run 'brew install mitmproxy' first." >&2
  exit 1
fi

if [ ! -f "$HOME/.mitmproxy/mitmproxy-ca-cert.pem" ]; then
  echo "error: mitm CA missing at ~/.mitmproxy/mitmproxy-ca-cert.pem." >&2
  echo "Run 'mitmdump --listen-port 8443' once (Ctrl-C to quit) to generate it." >&2
  exit 1
fi

CAPTURE_ADDON="tools/mitm-capture-addon.py"
REAL_OUT="/tmp/real-chrome-flows.jsonl"
OURS_OUT="/tmp/chromefetch-flows.jsonl"

# ---- Capture 1: real Chrome --------------------------------------------------

rm -f "$REAL_OUT"

echo "[1/3] Starting mitmdump for real-chrome capture → $REAL_OUT"
mitmdump -s "$CAPTURE_ADDON" \
         --listen-port 8443 \
         --set "capture_file=$REAL_OUT" \
         --set "termlog_verbosity=error" \
         --flow-detail 0 \
         > /tmp/mitm-real.log 2>&1 &
MITM_PID=$!

# Wait for mitm to bind the port
for i in 1 2 3 4 5 6 7 8; do
  if nc -z 127.0.0.1 8443 2>/dev/null; then
    break
  fi
  sleep 0.5
done

if ! nc -z 127.0.0.1 8443 2>/dev/null; then
  echo "error: mitmdump didn't bind :8443 in 4s. See /tmp/mitm-real.log" >&2
  kill $MITM_PID 2>/dev/null
  exit 1
fi

echo "      mitmdump PID=$MITM_PID. Driving real Chrome…"
npx tsx tools/capture-real-chrome-via-mitm.mts
REAL_EXIT=$?

echo "      stopping mitmdump"
kill $MITM_PID 2>/dev/null
wait $MITM_PID 2>/dev/null

if [ "$REAL_EXIT" -ne 0 ]; then
  echo "error: real-chrome capture script exited $REAL_EXIT" >&2
  exit $REAL_EXIT
fi

if [ ! -s "$REAL_OUT" ]; then
  echo "error: $REAL_OUT is empty — no flows captured. See /tmp/mitm-real.log" >&2
  exit 1
fi

REAL_LINES=$(wc -l < "$REAL_OUT")
echo "      captured $REAL_LINES flows from real Chrome"

# ---- Capture 2: chromeFetch --------------------------------------------------

rm -f "$OURS_OUT"

echo ""
echo "[2/3] Starting mitmdump for chromeFetch capture → $OURS_OUT"
mitmdump -s "$CAPTURE_ADDON" \
         --listen-port 8443 \
         --set "capture_file=$OURS_OUT" \
         --set "termlog_verbosity=error" \
         --flow-detail 0 \
         > /tmp/mitm-ours.log 2>&1 &
MITM_PID=$!

for i in 1 2 3 4 5 6 7 8; do
  if nc -z 127.0.0.1 8443 2>/dev/null; then
    break
  fi
  sleep 0.5
done

if ! nc -z 127.0.0.1 8443 2>/dev/null; then
  echo "error: mitmdump didn't bind :8443 in 4s. See /tmp/mitm-ours.log" >&2
  kill $MITM_PID 2>/dev/null
  exit 1
fi

echo "      mitmdump PID=$MITM_PID. Driving chromeFetch…"
npx tsx tools/capture-chromefetch-via-mitm.mts
OURS_EXIT=$?

echo "      stopping mitmdump"
kill $MITM_PID 2>/dev/null
wait $MITM_PID 2>/dev/null

if [ "$OURS_EXIT" -ne 0 ]; then
  echo "error: chromefetch capture script exited $OURS_EXIT" >&2
  exit $OURS_EXIT
fi

if [ ! -s "$OURS_OUT" ]; then
  echo "error: $OURS_OUT is empty — no flows captured. See /tmp/mitm-ours.log" >&2
  exit 1
fi

OURS_LINES=$(wc -l < "$OURS_OUT")
echo "      captured $OURS_LINES flows from chromeFetch"

# ---- Diff --------------------------------------------------------------------

echo ""
echo "[3/3] Diffing /search requests…"
npx tsx tools/diff-yelp-flows.mts
