#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA_DIR=${JOURNAL_DATA_DIR:-"$ROOT/data"}
BACKUP_DIR=${1:-"$ROOT/backups"}

usage() {
  printf '%s\n' \
    "Secret Sauce encrypted-data backup" \
    "" \
    "Usage: ./backup.sh [destination-directory]" \
    "" \
    "Stop the app with Control + C before running this." \
    "The archive contains encrypted databases plus plaintext journal names," \
    "policies and attempt counters. Keep it private." \
    "" \
    "Default destination: backups/"
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
esac

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this backup with sudo.\n' >&2
  exit 1
fi

if [ ! -d "$DATA_DIR" ]; then
  printf 'No journal data directory found at %s\n' "$DATA_DIR" >&2
  printf 'Start the app and create a journal first.\n' >&2
  exit 1
fi

if [ -f "$DATA_DIR/.lock" ]; then
  PID=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$DATA_DIR/.lock" | head -n 1)
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    printf 'Secret Sauce is still running (pid %s).\n' "$PID" >&2
    printf 'Stop it with Control + C in the terminal running ./start.sh, then retry.\n' >&2
    exit 1
  fi
fi

command -v tar >/dev/null 2>&1 || { printf 'tar is required.\n' >&2; exit 1; }
if command -v shasum >/dev/null 2>&1; then
  HASH_COMMAND=shasum
elif command -v sha256sum >/dev/null 2>&1; then
  HASH_COMMAND=sha256sum
else
  printf 'shasum or sha256sum is required.\n' >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
STAMP=$(date -u '+%Y%m%d-%H%M%S')
ARCHIVE="$BACKUP_DIR/secret-sauce-backup-$STAMP.tar.gz"
COUNTER=1
while [ -e "$ARCHIVE" ]; do
  COUNTER=$((COUNTER + 1))
  ARCHIVE="$BACKUP_DIR/secret-sauce-backup-$STAMP-$COUNTER.tar.gz"
done
CHECKSUM="$ARCHIVE.sha256"
STAGING=$(mktemp -d "$ROOT/.backup-stage.XXXXXX")
cleanup() { rm -rf "$STAGING"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

mkdir -p "$STAGING/data"
if ! cp -R "$DATA_DIR/." "$STAGING/data/"; then
  printf 'Could not copy the journal data for backup.\n' >&2
  exit 1
fi
rm -f "$STAGING/data/.lock"

JOURNAL_COUNT=$(find "$STAGING/data" -maxdepth 1 -name '*.db' -type f | wc -l | tr -d ' ')
{
  printf 'Secret Sauce backup\n'
  printf 'format=1\n'
  printf 'created_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf 'journal_database_count=%s\n' "$JOURNAL_COUNT"
} > "$STAGING/BACKUP-INFO.txt"

if ! tar -czf "$ARCHIVE" -C "$STAGING" .; then
  rm -f "$ARCHIVE"
  printf 'Could not create the backup archive.\n' >&2
  exit 1
fi
chmod 600 "$ARCHIVE"
if [ "$HASH_COMMAND" = shasum ]; then
  HASH=$(shasum -a 256 "$ARCHIVE" | awk '{ print $1 }')
else
  HASH=$(sha256sum "$ARCHIVE" | awk '{ print $1 }')
fi
printf '%s  %s\n' "$HASH" "$(basename "$ARCHIVE")" > "$CHECKSUM"
chmod 600 "$CHECKSUM"

printf 'Backup created: %s\n' "$ARCHIVE"
printf 'Checksum file:  %s\n' "$CHECKSUM"
printf 'Journal databases: %s\n' "$JOURNAL_COUNT"
printf 'Keep this backup private. It contains encrypted journals and plaintext journal metadata.\n'
