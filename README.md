# Secret Sauce

A private, local journal that runs in your web browser and can be packaged as a macOS desktop app. Keep multiple independent journals on one computer, each with its own encrypted database and passphrase. You can read, write, edit and delete entries for today or past dates, add optional times, emotions and places, and order entries within each day.

The browser version has **no third-party runtime packages**. It uses Node.js for the server, SQLite storage and encryption. The installer can use a compatible Node.js already on your computer, or install an official Node.js runtime inside this folder without changing your system.

Optional macOS packaging uses Electron and electron-builder as development dependencies. See [`docs/MACOS-APP.md`](docs/MACOS-APP.md) for universal DMG, import/export and packaging instructions and [`docs/MACOS-SIGNING.md`](docs/MACOS-SIGNING.md) for the signing/notarization checklist.

## Download the Mac app

Official builds are published only on this repository's [Releases page](https://github.com/GG-241/secret-sauce/releases). They run on Apple silicon and Intel Macs, and are signed and notarized by Apple.

1. Download the `.dmg` and the `.sha256` file from the same release into one folder.
2. Check the download: `shasum -a 256 -c Secret-Sauce-*.sha256` should print `OK`.
3. Open the DMG and drag **Secret Sauce** to **Applications**.

There is no passphrase recovery, and you are responsible for your backups.

To run or change the app from source, continue below. See [changing Secret Sauce](docs/CUSTOMIZING.md).

## Screenshots

The screenshots show sample entries, not real data.

![Welcome screen](docs/screenshots/welcome.png)

![Your journals: each one has its own passphrase](docs/screenshots/journals.png)

![Writing and reading entries, light theme](docs/screenshots/journal-light.png)

![The same journal in the dark theme](docs/screenshots/journal-dark.png)

![Settings: the optional secret key explained](docs/screenshots/secret-key.png)

## Requirements

- macOS or Linux
- Internet access only if Node.js needs to be downloaded
- A modern browser such as Safari, Chrome, Firefox or Edge
- About 250 MB of disk space if the installer downloads Node.js

Windows is not covered by the shell scripts. In PowerShell you can install Node.js 22.13+ and run `node server.js` from this folder.

---

## First-time setup

### Step 1: Open Terminal in this folder

```sh
cd ~/Documents/journal
```

If your folder is somewhere else, use:

```sh
cd /full/path/to/your/journal/folder
```

You can type `cd `, drag the folder into Terminal, and press Return.

### Step 2: Make the scripts executable

```sh
chmod +x install.sh start.sh stop.sh uninstall.sh backup.sh restore.sh build_dmg.sh
```

You normally only need to do this once.

### Step 3: Check what is already installed

```sh
./install.sh --check
```

You should see either:

```text
Project Node: v26.13.0 (...)
Dependencies are ready. Start with ./start.sh
```

or:

```text
System Node: v26.13.0 (...)
Dependencies are ready. Start with ./start.sh
```

If the check fails, continue to Step 4.

### Step 4: Install dependencies

```sh
./install.sh
```

What this does:

- Uses a compatible Node.js already on your computer; or
- Downloads the official Node.js runtime, verifies its SHA-256 checksum, and puts it in `.runtime/` inside this folder.
- Writes `.install-state` so the uninstaller knows what it owns.
- Does **not** install npm packages, Homebrew packages or anything system-wide.
- Does **not** delete or overwrite your journals.

Success looks like:

```text
Installing Node.js v26.13.0 for darwin-arm64 inside this project…
Installed project Node: v26.13.0
No global packages, Homebrew packages, or system Node installation were changed.
Next step: ./start.sh
```

### Step 5: Start the app

```sh
./start.sh
```

You will see something like:

```text
Secret Sauce is ready at http://127.0.0.1:49152
The server is available only on this computer. Press Ctrl+C to lock and close.
```

The start script opens your default browser automatically. The exact URL is also printed in Terminal; the port is random each time, so `3000` is not guaranteed.

To print the URL without opening a browser:

```sh
./start.sh --no-open
```

On first use:

1. Click **New journal**.
2. Enter a journal name.
3. Choose a passphrase of at least 12 characters.
4. Set the inactivity auto-lock interval in minutes. The default is 15.
5. Choose what happens after repeated wrong passphrases.
6. Click **Create journal**.

The default policy temporarily locks the journal for 30 seconds after 10 wrong attempts. The optional self-destruct policy permanently deletes the journal at the threshold. Self-destruct is off by default.

Typing, scrolling, tapping and navigating reset the auto-lock timer. If you leave the journal inactive for the configured number of minutes, the key is discarded and you must enter the passphrase again. You can change the interval later in **Settings**.

### Step 6: Stop the app

Return to the Terminal window that is running `./start.sh` and press:

```text
Control + C
```

You should see:

```text
Locking and closing Secret Sauce…
```

The in-memory key is discarded. The encrypted files remain on disk.

From another Terminal, the same clean shutdown is available with:

```sh
./stop.sh
```

For the packaged macOS app:

```sh
./stop.sh --desktop
```

To stop both the development server and packaged app:

```sh
./stop.sh --all
```

The script verifies the recorded process belongs to Secret Sauce before sending SIGTERM. It refuses to guess or kill an unrelated process.

Do not close the Terminal window to stop the app unless you have no other option. Use **Control + C** or `./stop.sh` for a clean shutdown.

### First launch and reset

When there are no journals, a three-step welcome appears: what the app does, the passphrase warning, and creating your first journal. **Skip** shows the empty journal list.

**Reset app…** at the bottom of the journal list erases **every journal and entry** on this device. It takes two steps: read what will be erased and tick the box, then type `DELETE ALL JOURNALS`. It asks for no passphrase, so it works if you have forgotten one, and anyone using your device can do it. Exported backups, backup and pre-import safety folders, and system snapshots such as Time Machine are not erased, so this is not secure erasure.

The app only answers addresses written as `127.0.0.1` or `localhost` with the port it printed.

### Using the journal

- **Journals** returns to the chooser. Only one journal can be unlocked at a time.
- **Settings** renames the journal, changes its auto-lock interval, changes its failed-passphrase policy, or changes the passphrase.
- **Lock** immediately discards the in-memory key.
- Typing, scrolling, tapping and navigation count as activity for auto-lock.
- **Quick save**, chosen in Settings, sets how to save from the keyboard: **⌘ + Enter** (Ctrl + Enter on Windows and Linux; the default), plain **Enter** (Shift + Enter adds a new line), or **Off**. The choice is kept on this computer. Enter in a one-line field, such as the location, saves only when plain Enter is chosen.
- Drag entries onto the labeled **Drop here** zones, or use the **↑ / ↓** buttons, to reorder a day.
- **Delete journal** in Settings requires the exact journal name and passphrase.
- **Secret key** (optional, per journal): a second key you save in a recovery kit, so a copied journal or backup cannot realistically be guessed. Turn it on when creating a journal or in Settings. This computer remembers it; another computer or a backup needs the kit. See [secret keys](docs/BACKUP-AND-RESTORE.md#secret-keys).
- **Settings**, always in the header, holds the choices for this computer: the theme (**System**, **Light** or **Dark**; System follows your device) and quick save. They are stored in cookies that hold only those choices. While a journal is open, Settings also shows that journal's own options.

---

## Every later use

```sh
cd ~/Documents/journal
./start.sh
```

The browser opens automatically. Press **Control + C** in that Terminal when finished, or run `./stop.sh` from another Terminal.

If `./start.sh` says Node.js is missing or too old:

```sh
./install.sh
./start.sh
```

---

## Back up your journal

Backups protect against accidental data changes during development, restores, or migrations. Code updates do not modify `data/`, but a backup is still the safest recovery point.

**Stop the app first** with **Control + C**, then run:

```sh
./backup.sh
```

The default destination is `backups/`, which is git-ignored. You will see:

```text
Backup created: .../backups/secret-sauce-backup-20261128-101500.tar.gz
Checksum file:  .../backups/secret-sauce-backup-20261128-101500.tar.gz.sha256
Journal databases: 1
```

Each backup contains the encrypted journal databases and the plaintext journal registry. **Keep backups private.** To use another destination:

```sh
./backup.sh /Volumes/MyBackupDrive/secret-sauce
```

The backup script refuses to run while the app is open so the SQLite files are consistent.

### Restore a backup

**Stop the app first**, then restore the newest backup:

```sh
./restore.sh
```

Or restore a specific file:

```sh
./restore.sh backups/secret-sauce-backup-20261128-101500.tar.gz
```

Type `RESTORE` when asked. The current data directory is moved to `backups/pre-restore-<timestamp>` before the backup is installed, so a mistaken restore can be reversed.

For an explicit non-interactive restore:

```sh
./restore.sh path/to/backup.tar.gz --yes
```

The restore script checks the SHA-256 checksum, rejects unsafe paths, and refuses to run if the app is open. Start the app again with `./start.sh` after restoring.

### Move journals to another computer

See **[Backing up, restoring and moving journals](docs/BACKUP-AND-RESTORE.md)** for step-by-step instructions, including merging newer entries in the Mac app and what to do with a secret key.

The browser version's `./restore.sh` replaces the data on that computer; it does not merge. Backups never contain passphrases or secret keys.

---

## About sudo

**Normal installation, starting and uninstalling do not need sudo.**

Do not run these scripts with `sudo`:

```sh
sudo ./install.sh       # Do not do this
sudo ./start.sh         # Do not do this
sudo ./uninstall.sh     # Do not do this
```

The scripts refuse to run as root. Running them with sudo creates root-owned files and can make later updates or removal fail.

Sudo may be needed only to repair ownership if a previous command already created root-owned files. If you see `Permission denied`, run this once from Terminal, replacing the folder path if yours is different:

```sh
sudo chown -R "$(id -un):$(id -gn)" "$HOME/Documents/journal"
```

Then run the normal script again **without sudo**.

---

## Uninstall

### Step 1: Stop the app first

Press **Control + C** in the Terminal running `./start.sh`.

### Step 2: Remove installer-owned dependencies

```sh
cd ~/Documents/journal
./uninstall.sh
```

Type `y` when asked, or skip the prompt with:

```sh
./uninstall.sh --yes
```

This removes:

- `.runtime/`, if the installer downloaded Node.js inside this folder
- `.install-state`

It does **not** remove:

- A system-wide Node.js installation
- Your journals in `data/`
- Your backups in `backups/`
- The application source files

### Step 3: Optional full journal deletion

Only if you intentionally want to destroy every journal on this device:

```sh
./uninstall.sh --purge-data
```

You must type `DELETE` to confirm. This is permanent and irreversible.

**This is not a secure erase.** Deleted files may remain in SSD cells, APFS snapshots, Time Machine, iCloud or other backups.

Existing `backups/` directories are intentionally preserved. Delete them separately if you are certain you no longer need them.

Remembered secret keys in `~/.secret-sauce/keys` are also preserved, so that backups can still be opened.

To remove the application itself after uninstalling dependencies, move the entire folder to the Trash.

---

## Where data lives

By default:

```text
data/
  journals.json          visible journal names and security policies
  <uuid>.db              one encrypted database per journal
  <uuid>.db-wal
  <uuid>.db-shm
  .lock                  prevents two app instances using the same data
```

The whole `data/` directory is ignored by git.

The packaged macOS app uses a separate, app-owned directory:

```text
~/Library/Application Support/Secret Sauce/data/
```

The `backup.sh` and `restore.sh` scripts operate on the repository's `data/` directory by default. Set `JOURNAL_DATA_DIR` to back up the packaged app's data while the app is stopped:

```sh
JOURNAL_DATA_DIR="$HOME/Library/Application Support/Secret Sauce/data" ./backup.sh
```

Every entry payload, including its date, time, text, emotions, location and ordering position, is encrypted with **AES-256-GCM**. Each journal also has a random 256-bit data key. Your passphrase derives a separate wrapping key with **scrypt** (N=2^17, r=8, p=1) and a random salt, and that key encrypts the data key. Changing the passphrase also replaces the data key and re-encrypts every entry. Backups made earlier still open with the passphrase they were made with.

Journals from version 1.0 are upgraded the next time you unlock them. **Export a backup first, and replace every older copy of the app:** an older version reports a wrong passphrase for an upgraded journal and counts the attempt, which can trigger self-destruct.

The app warns about easily guessed passphrases but lets you continue. **Suggest a passphrase** offers six random words from the [EFF word list](lib/eff_large_wordlist.NOTICE.txt). Anyone with a copy of your journal can try guesses on their own computer, where lockout does not apply, so a long, unique passphrase matters.

Passphrases are never stored.

Journal names, failure policies and failed-attempt counters in `journals.json` are **not encrypted**. They can be read or modified by someone with access to your files.

Only one journal can be unlocked at a time. Unlocking or switching closes the previous vault. Each journal has its own configurable inactivity auto-lock interval, defaulting to 15 minutes; the default can be changed in Settings without re-encrypting entries.

## Important limits

- **No passphrase recovery.** If you forget a passphrase, its entries cannot be recovered. The same applies if you lose a journal's secret key everywhere.
- **Copies can be guessed.** Without a secret key, anyone holding a copy of a journal can try passphrases on their own computer.
- **A secret key does not protect a compromised computer.** Software running as you, or someone using your account, can reach a remembered key.
- **Journal deletion is not forensic erasure.** Backups and filesystem snapshots may retain copies.
- **Self-destruct can cause irreversible loss.** Anyone with access to the device can trigger it by entering wrong passphrases if that policy is enabled.
- **Attempt counters can be tampered with.** They are a local safety control, not a security boundary.
- Encryption at rest does not protect an unlocked journal from someone using your logged-in computer or browser session.
- There is no cloud sync, GPS capture, audio recording or attachments.
- The interface and server are local only. The server binds to `127.0.0.1` and is not reachable from other devices.

## Optional settings and advanced use

Use a custom data location:

```sh
JOURNAL_DATA_DIR="$HOME/Documents/journal-data" ./start.sh
```

Use another folder for remembered secret keys (it must be outside the data folder):

```sh
JOURNAL_KEY_DIR="$HOME/.my-journal-keys" ./start.sh
```

Use a fixed port:

```sh
PORT=3000 ./start.sh
```

Adopt an existing single database:

```sh
JOURNAL_DB_PATH="$HOME/Documents/old-journal/journal.db" ./start.sh
```

When no multi-journal registry exists, the old database is adopted as **My Journal**.

Install a project-local Node runtime even if system Node is available:

```sh
./install.sh --local
```

## Troubleshooting

| Problem | Fix |
|---|---|
| `Permission denied` when running a script | Run `chmod +x install.sh start.sh stop.sh uninstall.sh backup.sh restore.sh build_dmg.sh` |
| Browser did not open automatically | Copy the URL printed by `./start.sh`, or run it again |
| `Node.js was not found` | Run `./install.sh` |
| `System Node ... is too old` | Run `./install.sh` to install a project-local runtime |
| Browser cannot open the URL | Use the exact URL printed after `./start.sh`, including the random port |
| Port already in use | Do not set a fixed port; the default chooses a free one |
| `Another Secret Sauce process is using ...` | Stop the other app Terminal with Control + C |
| `Permission denied` while installing or uninstalling | Read the **About sudo** section; fix ownership once, then rerun without sudo |
| Forgot a journal passphrase | Cannot be recovered; this is intentional |
| This journal also needs its secret key | Type the key from your recovery kit; see [backup and restore](docs/BACKUP-AND-RESTORE.md) |
| Journal shows a temporary lockout | Wait for the countdown shown on screen |
| Need to start over | Delete one journal in Settings, or use **Reset app…** to erase all of them. Back up first |

## Verify the installation

```sh
./install.sh --check
npm test
```

`npm test` uses temporary data directories and never touches your real journals. The suite covers journal isolation, encryption, legacy adoption, lockouts, self-destruct, manual deletion, passphrase changes, configurable activity-based auto-lock, ordering, shell backups, macOS app import/export, installer lifecycle and startup.

## Project files

| File | Purpose |
|---|---|
| `install.sh` | Checks or installs Node.js for this project |
| `start.sh` | Starts the local server, prints the URL and opens the browser |
| `stop.sh` | Safely stops the development server or packaged app |
| `build_dmg.sh` | Runs checks/tests and builds an unsigned or signed universal DMG |
| `backup.sh` | Creates a checksummed backup of the encrypted journal data |
| `restore.sh` | Verifies and restores a backup, preserving the replaced data |
| `uninstall.sh` | Removes installer-owned dependencies; preserves journals by default |
| `server.js` | Application entry point |
| `lib/` | Vault, journal registry and HTTP server |
| `public/` | Browser interface |
| `electron/` | Optional macOS desktop wrapper |
| `build/` | Application icon and hardened-runtime entitlements |
| `scripts/notarize-macos.sh` | Signs, notarizes and staples the universal DMG |
| `docs/MACOS-APP.md` | macOS packaging and signing instructions |
| `docs/CUSTOMIZING.md` | How to change the app and publish your own build |
| `docs/BACKUP-AND-RESTORE.md` | Backups, new computers, merging and secret keys |
| `LICENSE.md`, `COMMERCIAL.md` | Licence terms and how to ask for commercial permission |
| `test/` | Automated tests |
| `data/` | Development journals, created at runtime and git-ignored |
| `backups/` | Timestamped backups and pre-restore copies, git-ignored |
| `dist/` | Generated desktop builds, git-ignored |

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md): free to use, change and share for noncommercial purposes. Selling it or using it as a product needs the author's written permission; see [commercial use](COMMERCIAL.md). The source is public, but this is not an open-source licence.

The Mac app includes Electron, which carries its own licences inside the application bundle.
