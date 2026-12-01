#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
MODE=unsigned
SKIP_TESTS=0

usage() {
  printf '%s\n' \
    "Build a Secret Sauce macOS DMG" \
    "" \
    "Usage: ./build_dmg.sh [--unsigned | --signed] [--skip-tests]" \
    "" \
    "  (no option)   Build a local-test unsigned universal DMG." \
    "  --signed      Require Developer ID Application, build signed," \
    "                notarize, staple and produce the distribution DMG." \
    "  --skip-tests  Skip npm run check and npm test." \
    "  --help        Show this help." \
    "" \
    "Unsigned DMGs are for local testing only. Never distribute them."
}

for argument in "$@"; do
  case "$argument" in
    --unsigned) MODE=unsigned ;;
    --signed) MODE=signed ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this build with sudo.\n' >&2
  exit 1
fi

if [ "$MODE" = signed ]; then
  IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*"\(Developer ID Application: [^"]*\)"/\1/p' \
    | head -n 1)
  if [ -z "$IDENTITY" ]; then
    printf 'A signed build requires a Developer ID Application certificate.\n' >&2
    printf 'See docs/MACOS-SIGNING.md. Use --unsigned only for local testing.\n' >&2
    exit 1
  fi
  printf 'Signed build identity: %s\n' "$IDENTITY"
fi

command -v npm >/dev/null 2>&1 || { printf 'npm is required.\n' >&2; exit 1; }
cd "$ROOT"

if [ ! -x node_modules/.bin/electron-builder ]; then
  printf 'Installing packaging dependencies…\n'
  npm install
fi

if [ "$SKIP_TESTS" -ne 1 ]; then
  printf 'Running checks and tests…\n'
  npm run check
  npm test
fi

if [ "$MODE" = signed ]; then
  npm run package:mac
  ./scripts/notarize-macos.sh
  OUTPUT=$(find dist -maxdepth 1 -name 'Secret-Sauce-*-signed.dmg' -type f -print | sort | tail -n 1)
else
  npm run package:mac:unsigned
  VERSION=$(node -p "require('$ROOT/package.json').version")
  OUTPUT="$ROOT/dist/Secret-Sauce-$VERSION-universal.dmg"
fi

if [ -z "$OUTPUT" ] || [ ! -f "$OUTPUT" ]; then
  printf 'The DMG build did not produce an expected artifact.\n' >&2
  exit 1
fi
hdiutil verify "$OUTPUT" >/dev/null

printf '\nDMG:\n  %s\n' "$OUTPUT"
if [ "$MODE" = signed ]; then
  printf 'Signed and notarized. Verify with:\n'
  printf '  spctl --assess --type open --context context:primary-signature -v "%s"\n' "$OUTPUT"
else
  printf 'UNSIGNED local test build. Do not distribute it.\n'
  printf 'For distribution, follow docs/MACOS-SIGNING.md and run ./build_dmg.sh --signed.\n'
fi
