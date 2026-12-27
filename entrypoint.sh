#!/bin/sh
set -eu

POT_PID=""
APP_PID=""

cleanup() {
  if [ -n "$APP_PID" ]; then
    kill -TERM "$APP_PID" 2>/dev/null || true
  fi
  if [ -n "$POT_PID" ]; then
    kill -TERM "$POT_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}

trap 'cleanup; exit 0' TERM INT

if [ "${BGUTIL_DISABLED:-1}" != "1" ] && [ -f /opt/bgutil/build/main.js ]; then
  node /opt/bgutil/build/main.js --host 127.0.0.1 --port 4416 &
  POT_PID=$!
  echo "[entrypoint] started bgutil PO token server (pid=$POT_PID) on http://127.0.0.1:4416"
fi

node dist-server/server/index.js &
APP_PID=$!

set +e
wait "$APP_PID"
STATUS=$?
cleanup
exit "$STATUS"
