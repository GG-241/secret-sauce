#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA_DIR=${JOURNAL_DATA_DIR:-"$ROOT/data"}
PURGE_DATA=0
ASSUME_YES=0

usage() {
  printf '%s\n' \
    "Secret Sauce uninstaller" \
    "" \
    "Usage: ./uninstall.sh [--purge-data] [--yes]" \
    "" \
    "Removes the project-local Node.js runtime and installer state." \
    "Journal data in data/ is preserved by default." \
    "" \
    "  --purge-data  Also permanently delete all journals in the data directory." \
    "  --yes         Skip the removal confirmation. --purge-data still asks for DELETE." \
    "  --help        Show this help." \
    "" \
    "This uninstaller never uses sudo."
}

for argument in "$@"; do
  case "$argument" in
    --purge-data) PURGE_DATA=1 ;;
    --yes) ASSUME_YES=1 ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this uninstaller with sudo.\n' >&2
  exit 1
fi

if [ -f "$DATA_DIR/.lock" ]; then
  PID=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$DATA_DIR/.lock" | head -n 1)
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    printf 'Secret Sauce is still running (pid %s).\n' "$PID" >&2
    printf 'Stop it first with ./stop.sh or Ctrl+C in the terminal running ./start.sh.\n' >&2
    exit 1
  fi
fi

INSTALL_MODE=""
if [ -f "$ROOT/.install-state" ]; then
  INSTALL_MODE=$(sed -n 's/^mode=//p' "$ROOT/.install-state" | head -n 1)
fi

if [ -d "$ROOT/.runtime" ]; then
  if [ "$ASSUME_YES" -ne 1 ]; then
    printf 'Remove the project-local Node.js runtime installed by install.sh? [y/N] '
    read -r ANSWER
    case "$ANSWER" in
      y|Y|yes|YES) ;;
      *) printf 'Cancelled. Nothing was removed.\n'; exit 1 ;;
    esac
  fi
  if ! rm -rf "$ROOT/.runtime"; then
    printf 'Could not remove %s/.runtime.\n' "$ROOT" >&2
    printf 'Fix ownership with:\n  sudo chown -R %s:%s "%s"\n' "$(id -un)" "$(id -gn)" "$ROOT" >&2
    exit 1
  fi
  printf 'Removed project-local Node.js runtime.\n'
  rm -f "$ROOT/.install-state"
  printf 'Removed installer state.\n'
elif [ "$INSTALL_MODE" = "local" ]; then
  rm -f "$ROOT/.install-state"
  printf 'The installer state was removed; the project-local runtime was already absent.\n'
elif [ "$INSTALL_MODE" = "system" ] || [ -f "$ROOT/.install-state" ]; then
  rm -f "$ROOT/.install-state"
  printf 'No project-local Node.js was installed. The system Node.js was left untouched.\n'
else
  printf 'No project-local dependencies were installed. System Node was left untouched.\n'
fi

if [ "$PURGE_DATA" -eq 1 ]; then
  printf '\nWARNING: This permanently deletes every journal in:\n  %s\n' "$DATA_DIR"
  printf 'It is not a secure erase; backups and snapshots may retain copies.\n'
  printf 'Type DELETE to confirm journal deletion: '
  read -r CONFIRM || CONFIRM=""
  if [ "$CONFIRM" != "DELETE" ]; then
    printf 'Journal data was preserved.\n'
    printf 'Dependencies were removed. Uninstall finished.\n'
    exit 0
  fi
  if [ -d "$DATA_DIR" ]; then
    if ! rm -rf "$DATA_DIR"; then
      printf 'Could not remove journal data at %s.\n' "$DATA_DIR" >&2
      printf 'Check permissions; do not run this script with sudo.\n' >&2
      exit 1
    fi
    printf 'Deleted journal data directory: %s\n' "$DATA_DIR"
  else
    printf 'No journal data directory found at %s.\n' "$DATA_DIR"
  fi
else
  printf 'Journal data was preserved at %s\n' "$DATA_DIR"
fi

printf '\nUninstall finished. The application files remain in:\n  %s\n' "$ROOT"
printf 'Move that folder to the Trash when you no longer need the application itself.\n'
