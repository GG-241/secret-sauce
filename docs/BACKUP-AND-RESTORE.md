# Backing up, restoring and moving journals

## What you need to get a journal back

| | What it is | Where to keep it |
|---|---|---|
| **A backup** | Two files: `….tar.gz` and `….tar.gz.sha256` | Another disk or a storage service you trust |
| **Your passphrase** | One per journal | Your memory or a password manager |
| **Your recovery kit** | Only for journals with a secret key: a text file holding the key | **Apart from the backups**, for example printed or in a password manager |

Nothing can recover a lost passphrase. For a journal with a secret key, you also cannot recover it if you lose both the kit and the computer that remembers the key.

A backup holds your entries encrypted. Journal **names and settings are readable** in it, so keep it private. It never contains passphrases or secret keys.

## Make a backup

**Mac app**

1. Open the journal list.
2. Choose **Export backup…** (or **File → Export Encrypted Backup…**).
3. Pick where to save. Keep the `.tar.gz` and the `.sha256` file together.

**Browser version**

1. Stop the app with **Control + C** or `./stop.sh`.
2. Run `./backup.sh /Volumes/MyDrive/journal-backups` (without a folder, it saves to `backups/`).

Make a new backup after writing things you would not want to lose, and now and then check that you can restore one.

## Restore on a new computer

Take both backup files, and your recovery kit if you use a secret key.

**Mac app**

1. Install Secret Sauce from the [Releases page](https://github.com/GG-241/secret-sauce/releases) and open it.
2. On the welcome screen, go to step 3 and choose **Import a backup…** (or use **File → Import Backup…**).
3. Select the `.tar.gz` file. The `.sha256` file must be in the same folder.
4. Review the list and press **Import**. Journals that are new to this computer need no passphrase yet.
5. Open a journal with its passphrase. If it has a secret key, type the key from your recovery kit. This computer remembers it from then on.

**Browser version**

1. Install the app and run `./install.sh` (see the [README](../README.md)).
2. With the app stopped, run `./restore.sh /path/to/backup.tar.gz` and type `RESTORE`.
3. Run `./start.sh`, open a journal and enter its passphrase, plus the secret key if asked.

## Bring newer writing to a computer that already has the journal

**Mac app: merge.** Choose **Import backup…** and select the newer (or older) backup. Nothing changes until you press **Import**.

For each journal that is in both places, enter the passphrase of the journal on this computer. If the backup copy has a different passphrase, enter that too. Press **Compare**.

| Situation | What happens |
|---|---|
| Journal only in the backup | Added. If the name is taken, "(imported)" is added to it |
| Journal only on this computer | Left alone |
| Entry only in the backup | Added |
| One copy has a later version of an entry | The later version is used |
| An entry was edited in both places | **You choose** |
| Deleted in one place, unchanged in the other | Stays deleted |
| Deleted in one place, edited afterwards in the other | Kept, and listed for you |

For entries edited in both places you can keep this computer's version, keep the backup's, or **combine** them into one entry you can edit. **All newer**, **All older**, **All this computer** and **All backup** answer every clash in a journal at once; you can still change individual answers.

This computer keeps its own passphrase, secret key, name and settings for a journal it already had. Before anything is written, your journals are copied to `~/Library/Application Support/Secret Sauce/backups/pre-import-…`.

**Replace everything instead** discards the comparison and swaps *all* journals on this computer for the backup's, keeping the old ones in the same safety folder.

Two limits: entries last edited before version 1.1 have no history, so copies that differ are shown for you to choose; and entries deleted before 1.1 can come back.

**Browser version:** `./restore.sh` only **replaces**. Entries that exist only on that computer are not merged; the replaced data is kept in `backups/pre-restore-…`.

## Safety copies

Safety folders contain older copies of your journals, protected by the passphrase and key they had then. Delete them once you are sure you no longer need them.

## Secret keys

- **Turn it on:** tick **Add a secret key** when creating a journal, or use **Settings → Secret key**. Save the recovery kit and type back the last four characters.
- **Where it is remembered:** Mac app, in `~/Library/Application Support/Secret Sauce/keys`, protected by the macOS Keychain (copying that folder to another Mac does not work). Browser version, as owner-only files in `~/.secret-sauce/keys`, which are not encrypted, so a copy of your whole home folder includes them.
- **Forget on this computer:** the next unlock asks for the key. Have your kit first.
- **Turn it off:** the journal opens with its passphrase alone again. Backups made while it was on still need the key, so keep the kit.
- Deleting a journal, **Reset app** and uninstalling do **not** delete remembered keys, so older backups can still be opened. Delete the `keys` folder yourself only if no backup needs it.
- Turning the key on or changing the passphrase does not change backups you already made.

## Upgrading from version 1.0

Export a backup **before** opening your journals with 1.1, and replace every older copy of the app. A journal is upgraded when you unlock it. Version 1.0 then reports a wrong passphrase for it and **counts the attempt**, which can trigger self-destruct.

## If something goes wrong

| Message | What to do |
|---|---|
| The matching .sha256 checksum file is missing | Put both backup files in the same folder |
| Backup checksum verification failed | The file is damaged or changed. Use another copy |
| This journal also needs its secret key | Type the key from your recovery kit |
| That secret key has a typing mistake | Check each group of four characters |
| That secret key belongs to another journal or is an older one | Find the kit that matches this journal, or the date of this backup |
| The backup copy has a different passphrase | Enter the passphrase the journal had when that backup was made |
| This import is no longer open | It closed after 15 minutes without activity. Start the import again |
