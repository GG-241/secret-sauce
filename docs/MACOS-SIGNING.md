# macOS signing and notarization checklist

Use this to build a signed and notarized DMG with **your own** Apple Developer account. Unsigned builds are only for local testing and must not be distributed.

The signed artifact is:

```text
dist/Secret-Sauce-<version>-universal-signed.dmg
```

## Prerequisites

- Active paid Apple Developer Program membership
- Xcode command-line tools
- The app builds successfully with:

```sh
cd secret-sauce
npm install
npm test
npm run package:mac:unsigned
```

## Step 1: Install the Developer ID Application certificate

In Xcode:

1. Open **Xcode → Settings → Accounts**.
2. Select the Apple Developer team.
3. Click **Manage Certificates**.
4. Click **+** and choose **Developer ID Application**.
5. Confirm the certificate is created and downloaded.

Alternatively, create it from the Apple Developer portal and install the downloaded certificate in the login keychain.

## Step 2: Verify the certificate

```sh
security find-identity -v -p codesigning
```

A usable line looks like:

```text
"Developer ID Application: Your Name (TEAMID)"
```

Do not continue if only `Apple Development` is shown. `Apple Development` cannot produce a distributable notarized app.

## Step 3: Create the notarization profile

Run this yourself in Terminal:

```sh
xcrun notarytool store-credentials "secret-sauce-notary" \
  --apple-id "YOUR_APPLE_ID" \
  --team-id "YOUR_TEAM_ID"
```

Enter the app-specific password at the secure prompt. It is stored in the login Keychain. Never put the password in a repository file, shell history, issue, or chat.

The profile name `secret-sauce-notary` is the default expected by the script. To use another name:

```sh
NOTARY_PROFILE="my-profile" ./scripts/notarize-macos.sh
```

## Step 4: Build, sign and notarize

The wrapper runs checks and tests first:

```sh
./build_dmg.sh --signed
```

The equivalent underlying steps are:

```sh
npm run package:mac
./scripts/notarize-macos.sh
```

`build_dmg.sh --signed` stops if no Developer ID Application certificate is present.

Verify the app signature:

```sh
codesign --verify --deep --strict --verbose=2 \
  "dist/mac-universal/Secret Sauce.app"
codesign -dv --verbose=2 "dist/mac-universal/Secret Sauce.app" 2>&1 \
  | grep 'Authority=Developer ID Application'
```

## Step 5: Notarize, staple and create the final DMG

```sh
./scripts/notarize-macos.sh
```

The script:

1. Confirms the app is signed with Developer ID Application.
2. Notarizes and staples the app.
3. Builds a DMG containing the stapled app and an Applications shortcut.
4. Signs the DMG.
5. Notarizes and staples the DMG.
6. Runs a Gatekeeper assessment.

## Step 6: Verify the final artifact

```sh
xcrun stapler validate \
  "dist/Secret-Sauce-<version>-universal-signed.dmg"
spctl --assess --type open --context context:primary-signature -v \
  "dist/Secret-Sauce-<version>-universal-signed.dmg"
```

Expected result includes:

```text
accepted
source=Notarized Developer ID
```

Replace the version in the filename if `package.json` changes.

## Troubleshooting

| Problem | Action |
|---|---|
| No Developer ID identity | Install the certificate from Xcode or the Developer portal; check the correct keychain is unlocked |
| `errSecInternalComponent` during signing | Unlock the login keychain and rerun; do not use sudo |
| Notary profile not found | Repeat Step 3 and use the matching `NOTARY_PROFILE` |
| Notarization invalid | Inspect the `notarytool` log; common causes are missing hardened runtime, invalid entitlements or an unsigned nested executable |
| Gatekeeper rejects the DMG | Ensure both app and DMG were stapled, then rerun Step 6 |
| Build uses an old certificate | Delete stale copies from Keychain Access and keep one valid Developer ID Application identity |

## Security rules

- Never commit the Apple ID password, app-specific password, API private key, or exported `.p12` certificate.
- Do not run the packaging or notarization scripts with sudo.
- Do not distribute the unsigned DMG.
- Store notarization credentials only in the macOS Keychain.
