#!/usr/bin/env bash
# One-command bench: start the lab server, run the three scenarios against a
# real Chrome over CDP, print a summary. The script does not assume Chrome is
# already running; it reuses one on the CDP port if present.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${LAB_PORT:-4321}"
CDP="${CDP_PORT:-9222}"
PROFILE="${HOME}/.cache/seat-checkin-lab/chrome-profile"

mkdir -p "$PROFILE"
if ! curl -sf "http://127.0.0.1:${CDP}/json/version" >/dev/null 2>&1; then
  CHROME_BIN="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
  if [ ! -x "$CHROME_BIN" ]; then
    echo "Chrome not found at $CHROME_BIN (set CHROME_BIN)" >&2
    exit 1
  fi
  "$CHROME_BIN" \
    --headless=new --no-first-run --no-default-browser-check \
    --disable-background-networking --disable-extensions \
    --remote-debugging-port="$CDP" --user-data-dir="$PROFILE" \
    about:blank >/dev/null 2>&1 &
  CHROME_PID=$!
  trap 'kill "$CHROME_PID" 2>/dev/null || true' EXIT
  for _ in $(seq 1 120); do
    curl -sf "http://127.0.0.1:${CDP}/json/version" >/dev/null 2>&1 && break
    sleep 0.2
  done
fi

LAB_PORT="$PORT" CDP_PORT="$CDP" node bench/measure.mjs "$@"
STATUS=$?
# measure.mjs reuses an already-running Chrome; only clean up the one we started.
trap - EXIT
if [ -n "${CHROME_PID:-}" ]; then kill "$CHROME_PID" 2>/dev/null || true; fi
exit "$STATUS"
