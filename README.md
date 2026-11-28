# Reminders (Android)

A notes app for Android that combines notes with reminders. Notes have bold, underline, bullet and checkbox formatting. Any note can get a one-off or repeating reminder. A home-screen widget shows a note with working checkboxes. Data can be synced as an encrypted file to a GitHub repository (public or private).

## Features

- Notes with **bold**, *italic*, underline, bulleted and numbered lists, and checkboxes (tap a box to tick it; Enter adds the next line).
- Pin, colour, archive, trash and search. Light and dark themes, with a toggle in the top bar.
- Reminders with a date and time, or all day (fires at 09:00).
- Repeats: daily, weekly on chosen weekdays, monthly on a day, yearly on a month and day. Every N days, weeks, months or years.
- Overdue, Upcoming and Done views. Mark a reminder done to skip that occurrence.
- Android notifications for reminders, including when the app is closed. The next 10 occurrences are scheduled.
- Home-screen widget: pick a note, see its title and first 8 lines, and tap checklist rows to tick them. Tapping other text opens the app.
- Encrypted sync to GitHub: the data is merged with the remote copy (newest edit wins per note, deletions propagate), then encrypted with **AES-256-GCM**. The key comes from your password through **PBKDF2-SHA256 (600,000 iterations)**. The password is never stored.

## Build and install

Requirements: Node 18+, Java 17 or newer, and the Android SDK (Platform 34 or newer, with Build Tools).

```powershell
cd D:\Users\Shehan\Documents\Claude\reminders-app
npm install
npm run android
cd android
.\gradlew.bat assembleDebug
```

The APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`. Install it with `adb install -r`.

`npm run android` copies the web code from `index.html`, `css/` and `js/` into `www/`, then syncs it into the Android project. Run it after every change to the app code.

`android\local.properties` holds your SDK path and is specific to this computer.

## Set up GitHub sync

1. Create a repository (private recommended) and a **fine-grained personal access token** limited to that repository with *Contents: Read and write*.
2. In the app: ☰ menu → Sync & settings → choose GitHub → enter owner, repo, branch, file path and token → enter your sync password → **Sync now**.

Only the encrypted file is committed. The token is stored on the device.

## Widget

1. Long-press an empty spot on the home screen, open **Widgets**, and pick **Reminders**.
2. Drag it onto the screen. Choose the note it should show. The app must have been opened at least once so the notes list is loaded.

Checkbox taps are applied to the note the next time the app runs. The widget does not refresh while the app is closed, so open the app to see edits made elsewhere.

## Tests

```powershell
npm test
```

Runs recurrence rules, merge logic and encryption round-trips with Node's built-in test runner.

## Limits

- Sync is GitHub only. Google Drive sign-in and local-file sync are not offered on Android.
- Forgetting the sync password means the synced copy cannot be recovered.
- The widget shows up to 8 lines of a note.
- Sync runs manually, plus an automatic sync about 10 seconds after edits when GitHub is set up and the password was entered in this session.
