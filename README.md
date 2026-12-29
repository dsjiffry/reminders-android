# Reminders: a Google Keep alternative for Android

A free Android notes app that combines **notes with reminders**, a **home-screen note widget with checklists**, and **encrypted sync to your own GitHub repository**. No account, no ads, no tracking.

## Why this app exists

Google moved Keep-only users over to Google Tasks. We tried Tasks, and it did not work for how we take notes, so we built this app: a Keep-style notes app for Android that keeps the notes-and-reminders workflow, with your data under your control.

If you are looking for a Google Keep alternative, a notes app with reminders, or a simple checklist app for Android, this is it.

## Screenshots

<p align="center">
  <img src="docs/screenshots/home-light.png" alt="Notes home screen, light theme" width="260">
  <img src="docs/screenshots/home-dark.png" alt="Notes home screen, dark theme" width="260">
</p>
<p align="center">
  <img src="docs/screenshots/checklist.png" alt="Checklist note with ticked items" width="260">
  <img src="docs/screenshots/note-colours.png" alt="Note editor with the colour picker" width="260">
</p>

## Features

- **Notes** with bold, italic, underline, bulleted and numbered lists, and checkboxes. Tap a box to tick it, in the note or on its card. Enter adds the next line.
- **Keep-style layout**: colourful cards in a masonry grid, pin, colour, archive, trash and search.
- **Light and dark themes**, with a toggle in the top bar.
- **Reminders** with a date and time, or all day (fires at 09:00).
- **Repeats**: daily, weekly on chosen weekdays, monthly on a day, yearly on a month and day, or every N days, weeks, months or years.
- **Overdue, Upcoming and Done** views. Mark a reminder done to skip that occurrence.
- **Notifications**, including when the app is closed. Upcoming occurrences are scheduled up to a year ahead, within Android's limit of about 400 pending alarms: every one-off reminder first, then the soonest occurrences of the repeating ones (at most 60 for a daily reminder). They are refreshed each time the app opens. Notifications must be allowed for this to work.
- **Home-screen widget**: pick a note and see its title and checklist. The list scrolls, checkbox taps tick items, and the round open button opens the note in the app.
- **Encrypted sync to GitHub**: notes are merged with the remote copy (newest edit wins per note, deletions propagate), then encrypted with **AES-256-GCM**. The key comes from your password through **PBKDF2-SHA256 (600,000 iterations)**. The password is never sent anywhere or written to the sync file. On the phone it and the GitHub access token are kept encrypted with keys in the **Android Keystore** (so syncing works without retyping them), and neither is included in Android backups, so a restored phone asks for both again.
- **Import** from a Google Keep Takeout export.

## Install

Download the latest APK from the [Releases](../../releases) page and install it on your phone. You may need to allow installs from your browser or file manager.

## Build from source

Requirements: Node 18+, Java 17 or newer, and the Android SDK (Platform 34 or newer, with Build Tools).

```powershell
npm install
npm run android
cd android
.\gradlew.bat assembleDebug
```

The APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`. Install it with `adb install -r`.

`npm run android` copies the web code from `index.html`, `css/` and `js/` into `www/`, then syncs it into the Android project. Run it after every change to the app code.

`android\local.properties` holds your SDK path and is specific to your computer. Release builds need your own signing key in `android\keystore.properties`, which is never committed.

## Set up GitHub sync

1. Create a repository (private recommended) and a **fine-grained personal access token** limited to that repository with *Contents: Read and write*.
2. In the app: ☰ menu → Sync & settings → choose GitHub → enter owner, repo, branch, file path and token → enter your sync password → **Sync now**.

Only the encrypted file is committed. The token is kept encrypted by the **Android Keystore** on the phone (like the sync password) and is never written to the app settings, logs or the sync file. It is excluded from Android backups and device transfer, so a restored phone asks for the token and password again. Use **Forget saved token** in the settings to remove it. A token saved by an earlier version is moved into the Keystore the first time the new version starts. After updating, create a new GitHub token and revoke the old one: copies of the old token can linger in older backups.

## Tests

```powershell
npm test
```
