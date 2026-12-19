#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$DIR/data/runtime/parkpulse.pid"
STOPPED=0

stop_pid() {
  local pid="$1"
  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  echo "Stopping ParkPulse Nagpur (PID $pid)..."
  kill "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! kill -0 "$pid" 2>/dev/null; then
      STOPPED=1
      return 0
    fi
    sleep 0.3
  done
  kill -9 "$pid" 2>/dev/null || true
  STOPPED=1
}

if [[ -f "$PID_FILE" ]]; then
  FILE_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  stop_pid "$FILE_PID"
  rm -f "$PID_FILE"
fi

# Catch instances launched directly (e.g., python3 run.py) listening on port 8080 or matching run.py
PORT="${PORT:-8080}"
for pid in $(ss -tlnp 2>/dev/null | grep ":$PORT " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | sort -u); do
  CMD="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  if [[ "$CMD" == *"run.py"* ]]; then
    stop_pid "$pid"
  fi
done

if [[ "$STOPPED" -eq 1 ]]; then
  echo "ParkPulse Nagpur stopped."
else
  echo "ParkPulse Nagpur is not running."
fi
