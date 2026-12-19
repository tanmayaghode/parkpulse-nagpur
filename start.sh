#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNTIME_DIR="$DIR/data/runtime"
PID_FILE="$RUNTIME_DIR/parkpulse.pid"
LOG_FILE="$RUNTIME_DIR/server.log"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8080}"

mkdir -p "$RUNTIME_DIR"

# Check PID file first
if [[ -f "$PID_FILE" ]]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ -n "$OLD_PID" ]] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "ParkPulse Nagpur is already running (PID $OLD_PID)."
    echo "  Dashboard   : http://$HOST:$PORT/"
    echo "  Driver Mode : http://$HOST:$PORT/driver"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

# Also guard against an instance started outside start.sh
if pgrep -f "python3.*run\.py" >/dev/null 2>&1; then
  EXISTING="$(pgrep -af "python3.*run\.py" | head -n 1)"
  if curl -fsS --max-time 2 "http://$HOST:$PORT/api/health" >/dev/null 2>&1; then
    echo "ParkPulse Nagpur is already running: $EXISTING"
    echo "  Dashboard   : http://$HOST:$PORT/"
    echo "  Driver Mode : http://$HOST:$PORT/driver"
    echo "Run ./stop.sh first if you want to restart it."
    exit 0
  fi
fi

cd "$DIR"
setsid nohup env HOST="$HOST" PORT="$PORT" python3 -u run.py >>"$LOG_FILE" 2>&1 </dev/null &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

sleep 1.2
if kill -0 "$NEW_PID" 2>/dev/null; then
  echo "ParkPulse Nagpur started (PID $NEW_PID)."
  echo "  Dashboard   : http://$HOST:$PORT/"
  echo "  Driver Mode : http://$HOST:$PORT/driver"
  echo "  Logs        : $LOG_FILE"
else
  rm -f "$PID_FILE"
  echo "Failed to start ParkPulse Nagpur. Check logs:"
  tail -n 30 "$LOG_FILE" || true
  exit 1
fi
