#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA_DIR=${JOURNAL_DATA_DIR:-"$ROOT/data"}
BACKUP_DIR="$ROOT/backups"
ARCHIVE=""
ASSUME_YES=0

usage() {
  printf '%s\n' \
    "Secret Sauce encrypted-data restore" \
    "" \
    "Usage: ./restore.sh [archive.tar.gz] [--yes]" \
    "" \
    "Stop the app with Control + C before restoring." \
    "Without an archive argument, the newest backup in backups/ is used." \
    "The current data directory is moved into backups/pre-restore-* before replacement." \
    "" \
    "  --yes  Skip the RESTORE confirmation prompt." \
    "  --help Show this help."
}

for argument in "$@"; do
  case "$argument" in
    --yes) ASSUME_YES=1 ;;
    --help|-h) usage; exit 0 ;;
    -*) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
    *)
      if [ -n "$ARCHIVE" ]; then
        printf 'Only one archive may be provided.\n' >&2
        exit 2
      fi
      ARCHIVE=$argument
      ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this restore with sudo.\n' >&2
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

if [ -z "$ARCHIVE" ]; then
  if [ ! -d "$BACKUP_DIR" ]; then
    printf 'No backups found in %s\n' "$BACKUP_DIR" >&2
    exit 1
  fi
  ARCHIVE=$(find "$BACKUP_DIR" -maxdepth 1 -name 'secret-sauce-backup-*.tar.gz' -type f -print | sort | tail -n 1)
  if [ -z "$ARCHIVE" ]; then
    printf 'No backups found in %s\n' "$BACKUP_DIR" >&2
    exit 1
  fi
fi

if [ ! -f "$ARCHIVE" ]; then
  printf 'Backup archive not found: %s\n' "$ARCHIVE" >&2
  exit 1
fi
CHECKSUM="$ARCHIVE.sha256"
if [ ! -f "$CHECKSUM" ]; then
  printf 'Checksum file not found: %s\n' "$CHECKSUM" >&2
  printf 'Refusing to restore an unverified backup.\n' >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL=$(shasum -a 256 "$ARCHIVE" | awk '{ print $1 }')
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL=$(sha256sum "$ARCHIVE" | awk '{ print $1 }')
else
  printf 'shasum or sha256sum is required.\n' >&2
  exit 1
fi
EXPECTED=$(awk 'NR == 1 { print $1 }' "$CHECKSUM")
if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
  printf 'Backup checksum verification failed. Nothing was restored.\n' >&2
  exit 1
fi

if ! tar -tzf "$ARCHIVE" >/dev/null 2>&1; then
  printf 'The backup archive is unreadable. Nothing was restored.\n' >&2
  exit 1
fi
UNSAFE=$(tar -tzf "$ARCHIVE" | awk '
  /^\// { print; next }
  /(^|\/)\.\.(\/|$)/ { print; next }
  $0 != "./" && $0 != "./data" && $0 != "./BACKUP-INFO.txt" && $0 !~ /^\.\/data\// { print }
')
if [ -n "$UNSAFE" ]; then
  printf 'The backup contains unexpected paths. Nothing was restored:\n%s\n' "$UNSAFE" >&2
  exit 1
fi

STAGING=$(mktemp -d "$ROOT/.restore-stage.XXXXXX")
cleanup() { rm -rf "$STAGING"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
tar -xzf "$ARCHIVE" -C "$STAGING"
if [ ! -d "$STAGING/data" ]; then
  printf 'The backup does not contain a data directory. Nothing was restored.\n' >&2
  exit 1
fi

printf '\nAbout to restore:\n  %s\ninto:\n  %s\n' "$ARCHIVE" "$DATA_DIR"
if [ "$ASSUME_YES" -ne 1 ]; then
  printf 'Type RESTORE to continue: '
  read -r CONFIRM || CONFIRM=""
  if [ "$CONFIRM" != "RESTORE" ]; then
    printf 'Restore cancelled. Nothing was changed.\n'
    exit 1
  fi
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
STAMP=$(date -u '+%Y%m%d-%H%M%S')
PRE_RESTORE="$BACKUP_DIR/pre-restore-$STAMP"
COUNTER=1
while [ -e "$PRE_RESTORE" ]; do
  COUNTER=$((COUNTER + 1))
  PRE_RESTORE="$BACKUP_DIR/pre-restore-$STAMP-$COUNTER"
done

if [ -d "$DATA_DIR" ]; then
  if ! mv "$DATA_DIR" "$PRE_RESTORE"; then
    printf 'Could not preserve the current data directory. Nothing was restored.\n' >&2
    exit 1
  fi
fi

if ! mv "$STAGING/data" "$DATA_DIR"; then
  if [ -d "$PRE_RESTORE" ]; then
    mv "$PRE_RESTORE" "$DATA_DIR" || true
  fi
  printf 'Restore failed. The previous data directory was restored.\n' >&2
  exit 1
fi

chmod 700 "$DATA_DIR" 2>/dev/null || true
find "$DATA_DIR" -type f -exec chmod 600 {} \; 2>/dev/null || true

printf 'Restore complete: %s\n' "$DATA_DIR"
if [ -d "$PRE_RESTORE" ]; then
  printf 'Previous data preserved at: %s\n' "$PRE_RESTORE"
fi
printf 'Start the app with ./start.sh\n'
