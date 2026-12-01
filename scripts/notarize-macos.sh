#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DIST="$ROOT/dist"
PROFILE=${NOTARY_PROFILE:-secret-sauce-notary}
VERSION=$(node -p "require('$ROOT/package.json').version")

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this with sudo.\n' >&2
  exit 1
fi

IDENTITY=$(security find-identity -v -p codesigning 2>/dev/null \
  | sed -n 's/.*"\(Developer ID Application: [^"]*\)"/\1/p' \
  | head -n 1)
if [ -z "$IDENTITY" ]; then
  printf 'No Developer ID Application certificate found.\n' >&2
  printf 'Install one in the login keychain, then run ./scripts/notarize-macos.sh again.\n' >&2
  exit 1
fi

APP=$(find "$DIST" -maxdepth 3 -type d -name 'Secret Sauce.app' -print | head -n 1)
if [ -z "$APP" ]; then
  printf 'Secret Sauce.app was not found under dist/.\n' >&2
  printf 'Run npm run package:mac first.\n' >&2
  exit 1
fi

if ! codesign --verify --deep --strict "$APP" 2>/dev/null; then
  printf 'The application is not validly signed. Run npm run package:mac with the Developer ID certificate installed.\n' >&2
  exit 1
fi
if ! codesign -dv --verbose=2 "$APP" 2>&1 | grep -q 'Authority=Developer ID Application'; then
  printf 'The application is not signed with Developer ID Application.\n' >&2
  exit 1
fi

command -v xcrun >/dev/null 2>&1 || { printf 'Xcode command-line tools are required.\n' >&2; exit 1; }
command -v hdiutil >/dev/null 2>&1 || { printf 'hdiutil is required.\n' >&2; exit 1; }

printf 'Signing identity: %s\n' "$IDENTITY"
printf 'Notary profile:  %s\n' "$PROFILE"

ZIP="$DIST/Secret-Sauce-$VERSION-app.zip"
rm -f "$ZIP"
ditto -c -k --keepParent "$APP" "$ZIP"
printf 'Submitting the application for notarization…\n'
xcrun notarytool submit "$ZIP" --keychain-profile "$PROFILE" --wait
rm -f "$ZIP"
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"

STAGE="$DIST/dmg-stage"
DMG="$DIST/Secret-Sauce-$VERSION-universal-signed.dmg"
rm -rf "$STAGE" "$DMG"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/Secret Sauce.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname 'Secret Sauce' -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"
codesign --force --timestamp --sign "$IDENTITY" "$DMG"
printf 'Submitting the DMG for notarization…\n'
xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"
spctl --assess --type open --context context:primary-signature -v "$DMG"

printf '\nSigned and notarized DMG:\n  %s\n' "$DMG"
