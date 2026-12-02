# Secret Sauce for macOS

The desktop build wraps the existing local journal server in Electron and produces a universal `.dmg` for Apple Silicon and Intel Macs.

The packaged app stores a **new, separate** journal database at:

```text
~/Library/Application Support/Secret Sauce/data/
```

It does not automatically read the development journal in this repository. Use the app's encrypted import feature to move an existing journal into it.

## Import and export encrypted journals

The packaged desktop app has native menu commands:

- **File → Export Encrypted Backup…**
- **File → Import Backup…**
- **File → Replace All Journals from Backup…**

The journal chooser also shows **Export backup…** and **Import backup…** buttons when running inside the desktop app.

Export includes **all journals** and creates two files:

```text
Secret-Sauce-backup-<timestamp>.tar.gz
Secret-Sauce-backup-<timestamp>.tar.gz.sha256
```

Keep both files together. They contain encrypted databases plus plaintext journal names, policies and attempt counters. Store them privately.

Exporting while a journal is unlocked asks for confirmation, locks it first, and then writes a consistent backup.

Importing (**File → Import Backup…**) verifies the checksum and archive contents, then shows a review screen. Journals only in the backup are added; journals in both places can be compared and merged. Nothing changes until you press **Import**, and the current data is first copied to `~/Library/Application Support/Secret Sauce/backups/pre-import-<timestamp>`.

**File → Replace All Journals from Backup…** (or **Replace everything instead** on the review screen) swaps all journals for the backup's after a warning, keeps the old data in the same safety folder, and restarts the app.

Full steps, including secret keys and moving the development journal into the app: [backup and restore](BACKUP-AND-RESTORE.md).

## Build the app locally

```sh
npm install
npm run desktop
```

This opens the desktop window without building a DMG.

## Build an unsigned DMG

```sh
./build_dmg.sh --unsigned
```

This runs checks and tests, installs packaging dependencies when needed, builds the universal DMG, verifies it, and prints the artifact path. The result is for local testing only.

To skip checks and tests:

```sh
./build_dmg.sh --unsigned --skip-tests
```

The raw npm command remains available as `npm run package:mac:unsigned`.

## Prerequisites for a signed DMG

1. An active Apple Developer Program membership.
2. A **Developer ID Application** certificate installed in the login keychain.
3. Xcode command-line tools.
4. A notarization keychain profile.

Check the certificate:

```sh
security find-identity -v -p codesigning
```

You must see a line containing:

```text
Developer ID Application: Your Name (TEAMID)
```

Create the notarization profile once, in your own Terminal:

```sh
xcrun notarytool store-credentials "secret-sauce-notary" \
  --apple-id "YOUR_APPLE_ID" \
  --team-id "YOUR_TEAM_ID"
```

Enter the app-specific password at the secure prompt. Do not put the password in a repository file or share it.

## Build, sign, notarize and staple

```sh
./build_dmg.sh --signed
```

Or run the two underlying steps directly:

```sh
npm run package:mac
./scripts/notarize-macos.sh
```

The final artifact is:

```text
dist/Secret-Sauce-<version>-universal-signed.dmg
```

The script:

1. Checks that `Secret Sauce.app` is signed with Developer ID Application.
2. Notarizes and staples the app.
3. Builds a DMG containing the stapled app and an Applications shortcut.
4. Signs the DMG.
5. Notarizes and staples the DMG.
6. Runs a Gatekeeper assessment.

The certificate and Apple credentials never enter the repository. The notarization profile lives in the macOS Keychain.

## Verification

```sh
codesign --verify --deep --strict --verbose=2 "dist/mac-universal/Secret Sauce.app"
spctl --assess --type execute --verbose=2 "dist/mac-universal/Secret Sauce.app"
xcrun stapler validate "dist/Secret-Sauce-<version>-universal-signed.dmg"
spctl --assess --type open --context context:primary-signature -v \
  "dist/Secret-Sauce-<version>-universal-signed.dmg"
```

A successful Gatekeeper result says `accepted` and names the Developer ID signer.

## Data and privacy notes

- The app has a hardened runtime and no remote navigation. Its only extra permission is just-in-time compilation, so it loads no unverified code libraries.
- Electron's developer entry points (run as Node, `NODE_OPTIONS`, debugger arguments) are switched off, and the app runs only its own verified code archive. `test/hardening.test.js` guards these settings. This does not protect against software that already controls your account in other ways, such as recording your typing.
- The renderer has Node integration disabled, context isolation enabled, and sandboxing enabled.
- The local server binds only to `127.0.0.1` on a random port.
- Journal entries remain encrypted with the existing AES-256-GCM format.
- App data is stored outside the application bundle, so replacing the app does not replace journals.
- No signing secrets or notary credentials are stored in the repository.
