# Earn and Save

Personal, offline-first app (PWA) for Android, mobile web and desktop web. No server, no login.
All data is stored in the device's built-in database (IndexedDB). Internet is needed only to send email / WhatsApp.

## Features
- **Earnings**: planned vs actual amount, due date, reminder; record payments (full / half / 25% / custom), balance and status
- **Expenses and Profit**: total income (received) − all expenses = net profit, by month and category, plus expected profit
- **Loans**: borrowed / lent, installments, next due date, reminders
- **Tasks / to-do**: date, time, description, reminder
- **Savings** goals with deposits / withdrawals
- **Customers**, **Messages** (SMS / email / WhatsApp with editable templates), **Quotations** (send, print/PDF, convert to earning)
- Email or SMS any payment / loan / savings **history**, or the profit report
- Reminders on Home + notifications + calendar (.ics) export; optional PIN lock; JSON backup / restore

## Publish (GitHub Pages) so Android can install by link
```
git init
git add .
git commit -m "Earn and Save"
git branch -M main
git remote add origin https://github.com/nipuna05/earnandsave.git
git push -u origin main
```
Then GitHub → repo **Settings → Pages → Deploy from branch → main / (root)**.
Install link: **https://nipuna05.github.io/earnandsave/**

## Install on Android
Open the link in Chrome → menu ⋮ → **Install app** (or an "Install" button in Settings). It then works offline from the home screen.
(iPhone: Safari → Share → Add to Home Screen.)

## Run locally
`python -m http.server 8000` then open http://localhost:8000 (service worker needs https or localhost).

## Notes
- Back up regularly (Settings → Backup): uninstalling or clearing browser data erases the database.
- Web apps cannot send SMS silently; the SMS/email/WhatsApp buttons open your phone's app with the message filled in.
- Need a real `.apk`? Paste the published link into https://www.pwabuilder.com to generate one.

## Releasing an update (shows in the app's Updates tab)
1. Change the code, then bump `APP_VERSION` at the top of `app.js` and `CACHE` in `sw.js`.
2. Add an entry at the top of `history` in `version.json` and set `"version"` to the new number.
   - `"type": "optional"`: users see it in the Updates tab and can update when they like.
   - `"type": "mandatory"`: users are blocked by an "Update required" screen until they update.
   - To force everyone below a version, raise `"minVersion"`.
3. `git commit` and `git push`. Installed apps check on open (and every 6 hours).

Updating always installs **every** pending release at once (optional ones that were skipped plus the mandatory one). Data on the device is never touched.

## Android APK (offline app)
The APK is built in the cloud by `.github/workflows/apk.yml` (Capacitor wrapper, files bundled inside the app, works offline).
- One-time setup: a signing key stored as repo secrets `ANDROID_KEYSTORE_B64`, `ANDROID_KS_PASS`, `ANDROID_KS_ALIAS`
  (keep the keystore file safe: it is needed to ship updates that install over old versions).
- Build + publish: bump the version (see above), then `git tag v1.2.0 && git push origin v1.2.0`.
  The workflow attaches `EarnAndSave.apk` to a GitHub Release.
- Download link (always the latest): https://github.com/nipuna05/earnandsave/releases/latest/download/EarnAndSave.apk
- Install: open the link on the phone, allow "install unknown apps" for the browser, tap the file.

Web vs installed app: the web version always loads the newest files, so it has no Updates tab.
The installed app / APK checks for updates whenever it has internet and shows a notification
(mandatory or optional); the APK's "Update now" downloads the new APK.
