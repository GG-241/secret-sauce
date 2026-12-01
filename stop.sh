#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DEV_DATA=${JOURNAL_DATA_DIR:-"$ROOT/data"}
DESKTOP_DATA=${SECRET_SAUCE_DESKTOP_DATA:-"$HOME/Library/Application Support/Secret Sauce/data"}
MODE=development

usage() {
  printf '%s\n' \
    "Stop Secret Sauce safely" \
    "" \
    "Usage: ./stop.sh [--desktop | --all]" \
    "" \
    "  (no option)  Stop the development server using data/ or JOURNAL_DATA_DIR." \
    "  --desktop    Stop the packaged macOS app using Application Support data." \
    "  --all        Stop both." \
    "  --help       Show this help." \
    "" \
    "The script verifies the recorded PID belongs to Secret Sauce before sending SIGTERM."
}

for argument in "$@"; do
  case "$argument" in
    --desktop) MODE=desktop ;;
    --all) MODE=all ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this script with sudo.\n' >&2
  exit 1
fi

stop_instance() {
  LABEL=$1
  DATA_DIR=$2
  LOCK="$DATA_DIR/.lock"

  if [ ! -f "$LOCK" ]; then
    printf '%s is not running.\n' "$LABEL"
    return 0
  fi

  PID=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$LOCK" | head -n 1)
  if [ -z "$PID" ]; then
    printf '%s has an unreadable lock file; refusing to guess a PID.\n' "$LABEL" >&2
    return 1
  fi

  if ! kill -0 "$PID" 2>/dev/null; then
    printf '%s is not running; removing stale lock.\n' "$LABEL"
    rm -f "$LOCK"
    return 0
  fi

  COMMAND=$(ps -p "$PID" -o command= 2>/dev/null || true)
  case "$COMMAND" in
    *server.js*|*"Secret Sauce"*) ;;
    *)
      printf 'Refusing to stop pid %s because it does not look like Secret Sauce.\n' "$PID" >&2
      return 1
      ;;
  esac

  printf 'Stopping %s (pid %s)…\n' "$LABEL" "$PID"
  if ! kill -TERM "$PID" 2>/dev/null; then
    printf 'Could not send SIGTERM to pid %s.\n' "$PID" >&2
    return 1
  fi

  COUNT=0
  while kill -0 "$PID" 2>/dev/null && [ "$COUNT" -lt 50 ]; do
    sleep 0.1
    COUNT=$((COUNT + 1))
  done
  if kill -0 "$PID" 2>/dev/null; then
    printf '%s did not stop within 5 seconds.\n' "$LABEL" >&2
    return 1
  fi
  rm -f "$LOCK"
  printf '%s stopped.\n' "$LABEL"
}

case "$MODE" in
  development) stop_instance "Secret Sauce development server" "$DEV_DATA" ;;
  desktop) stop_instance "Secret Sauce desktop app" "$DESKTOP_DATA" ;;
  all)
    stop_instance "Secret Sauce development server" "$DEV_DATA"
    stop_instance "Secret Sauce desktop app" "$DESKTOP_DATA"
    ;;
esac
