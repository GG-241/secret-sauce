#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
LOCAL_NODE="$ROOT/.runtime/node/bin/node"
OPEN_BROWSER=${OPEN_BROWSER:-1}

usage() {
  printf '%s\n' \
    "Start Secret Sauce" \
    "" \
    "Usage: ./start.sh [--no-open]" \
    "" \
    "  --no-open  Print the URL without opening the default browser." \
    "  --help     Show this help." \
    "" \
    "Press Control + C or run ./stop.sh to stop."
}

for argument in "$@"; do
  case "$argument" in
    --no-open) OPEN_BROWSER=0 ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run Secret Sauce with sudo.\n' >&2
  exit 1
fi

node_works() {
  [ -n "${1:-}" ] && [ -x "$1" ] || return 1
  "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' >/dev/null 2>&1
}

if node_works "$LOCAL_NODE"; then
  NODE_BIN=$LOCAL_NODE
elif command -v node >/dev/null 2>&1 && node_works "$(command -v node)"; then
  NODE_BIN=$(command -v node)
else
  printf 'Secret Sauce needs Node.js 22.13 or newer.\n' >&2
  printf 'Run ./install.sh first.\n' >&2
  exit 1
fi

cd "$ROOT"
export OPEN_BROWSER
exec "$NODE_BIN" server.js
