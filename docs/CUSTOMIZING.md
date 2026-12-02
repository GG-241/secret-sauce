# Changing Secret Sauce

You may adapt the app within the terms of the [licence](../LICENSE.md). See [commercial use](../COMMERCIAL.md) before selling it or building it into a product.

## Run and test your copy

```sh
./install.sh
./start.sh
npm run check
npm test
```

Try changes against an empty data folder so your own journals are never at risk:

```sh
JOURNAL_DATA_DIR="$(mktemp -d)" ./start.sh
```

## Common changes

| What | Where |
|---|---|
| Colours, for both themes | The tokens at the top of `public/styles.css`. If you change `--paper`, change `WINDOW_BACKGROUNDS` in `electron/theme.js` too. Tests check text contrast. |
| Emotion choices and on-screen wording | `public/index.html` |
| Default auto-lock and failed-attempt policy | `DEFAULT_AUTO_LOCK_MINUTES` and `DEFAULT_POLICY` in `lib/journals.js`, plus the matching form defaults in `public/index.html` and `public/app.js` |
| Lockout delays and journal limit | `LOCKOUT_BASE_MS`, `LOCKOUT_MAX_MS` and `MAX_JOURNALS` in `lib/journals.js` |
| Minimum passphrase length | `lib/vault.js` and the `minlength` attributes in `public/index.html` |
| Port and data folder | `PORT` and `JOURNAL_DATA_DIR` environment variables (see the README) |

## Take care with encryption

The settings in `lib/vault.js` and `lib/secretkey.js` (the cipher, the key record format and the `secret-sauce-…` labels used to authenticate data) are part of how existing journals are read. You may raise `KDF.N` within `MIN_N` and `MAX_N`, because each journal records the settings it was saved with. Changing them can make journals created earlier **impossible to open**. Back up first, and add a migration and tests.

## Icon

The artwork is `build/icon.svg`; copy it to `public/icon.svg`. For the Mac app, export it as a 1024×1024 transparent PNG named `icon.png`, then:

```sh
mkdir -p build/icon.iconset
for size in 16 32 128 256 512; do
  sips -z $size $size icon.png --out build/icon.iconset/icon_${size}x${size}.png
  sips -z $((size * 2)) $((size * 2)) icon.png --out build/icon.iconset/icon_${size}x${size}@2x.png
done
iconutil -c icns build/icon.iconset -o build/icon.icns
```

## Publish your own build

A changed app is not an official build. Before sharing one:

1. Give it its own name and `appId`: `productName` and `build.appId` in `package.json`, and `APP_NAME` in `electron/main.js`. The name also appears in the shell scripts, `scripts/notarize-macos.sh` and some tests; search for `Secret Sauce` and `Secret-Sauce`.
2. Keep `LICENSE.md` and its `Required Notice` line.
3. Sign it with **your own** Apple Developer ID. See [macOS signing](MACOS-SIGNING.md).
