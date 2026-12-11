# Personal Cloud

Private, self-hosted cloud storage for Windows, packaged for the desktop by **The Logic Forge**.

Personal Cloud runs the application server on your own PC, keeps files in a folder you choose,
and opens the interface in a dedicated desktop window. A notification-area icon keeps the
server reachable while the window is closed.

## Project structure

The backend and the front end are separate applications inside one repository:

```text
The Logic Forge\
├── server\        Express API, routes, SQLite access, security middleware
├── web\           React front end (index.html, src\, public\, vite.config.js)
│   ├── src\theme.css   one stylesheet: base, glass, forge, midnight, aurora and light layers
│   └── dist\      production build served by the API (npm run build)
├── electron\      Personal Cloud desktop shell (window, tray, setup wizard)
├── controller\    standalone Server Controller (API 3102, Web Manager 3101, supervision)
├── manager-web\   Server Manager page served by the controller
├── manager-desktop\ separate Server Manager desktop app (window + tray)
├── mobile\        Android shell assets (the connect screen that ships in the app)
├── android\       generated Capacitor project for the Android app
├── data\          local runtime data (not committed)
│   ├── db\        project-local SQLite database and secrets
│   ├── logs\      server and development logs
│   ├── certs\     local TLS test certificates
│   └── cache\     downloaded installers and speed-test files
├── scripts\       install, start/stop, Tailscale, packaging and dev helpers
├── build\         installer resources (icons, NSIS include)
├── docs\          documentation and this project's full reference
├── logo-animation\ logo reveal source (rendered stills and video are not committed)
└── release\       generated installers (not committed)
```

The **storage root** chosen during setup (`%USERPROFILE%\PersonalCloud` by default) is separate
from `data\`: it holds the library, blobs, backups and the live metadata database. When
`STORAGE_ROOT` / `DATA_DIR` are set in `.env` (for example `D:\MyCloudStorage`), those paths win.

## Install

1. Run `Personal-Cloud-Setup-1.0.2-x64.exe`.
2. Choose **Only for me** when Windows asks about the install scope. No administrator rights are required.
3. Optionally change the install folder, then select **Install**.
4. Leave **Run Personal Cloud** selected and select **Finish**.

The first launch opens the branded five-step setup wizard:

| Step | What it does |
| --- | --- |
| Welcome | Confirms the app version and what setup will do. |
| Storage | Chooses the folder that holds files, the database, and backups. The wizard checks free space and existing data. |
| Administrator | Creates the first administrator account (12-64 character password), unless the selected folder already contains one. |
| Preferences | Chooses Windows startup behavior and local-only or Tailscale Serve remote access. |
| Ready | Shows a summary and opens the dashboard. |

## What gets stored where

- **Application:** the per-user install folder selected during setup, normally
  `%LOCALAPPDATA%\Programs\Personal Cloud`.
- **Settings and logs:** `%APPDATA%\PersonalCloud`
  (`desktop.json`, `setup.complete`, `logs\desktop.log`, `logs\server.log`).
- **Storage root:** `%USERPROFILE%\PersonalCloud` by default, or the folder chosen in the wizard.
  - `data\cloud.db` - SQLite database
  - `blobs\` - uploaded file content
  - `backups\` - application backups
  - `db\` - import/export folder
  - `.uploads\` - temporary upload staging

## Day-to-day use

- **Tray icon:** open the dashboard, open storage, copy the private address, restart the server,
  open logs, change setup, or exit.
- **Close the window:** the server keeps running in the notification area.
- **Exit Personal Cloud:** stops the local server cleanly.
- **Start with Windows:** creates a per-user shortcut in the Startup folder. When paired with
  **Start minimized**, the server starts directly in the notification area.

## Server Manager (separate desktop app)

Personal Cloud ships a second, separately installable app for supervision:
**Personal Cloud Server Manager** (`Personal-Cloud-Server-Manager-Setup-1.0.2-x64.exe`).

- It shows the Server Manager page (start/stop/restart the backend, the Tailnet card and the
  logs) in its own window and signs itself in through the loopback-only local key, so no access
  key has to be typed on this PC.
- Its tray menu controls the backend, opens Personal Cloud, opens the logs folder, offers
  **Start with Windows**, and separates **Quit Server Manager (server keeps running)** from
  **Stop Server and Quit**.
- Both desktop apps talk to the same detached controller. The manager keeps its Chromium
  profile in `%APPDATA%\PersonalCloudServerManager`, so it can run beside the front end.
- The front end's tray has **Open Server Manager**, which launches the manager app (and falls
  back to the browser page at `http://127.0.0.1:3101/`).

Source command: `npm run manager`. Full details: `docs/SERVER_MANAGER.md`.

## Backup and recovery

Back up the entire storage root while the app is closed (or use the backup feature in the
application). The database, blobs, and backup folder belong together. Restoring is a matter of
placing the complete storage root back and pointing the wizard at it with **Setup / Change
Storage**. See `docs/BACKUP_RESTORE.md` for the full procedure.

## Private remote access with Tailscale

Remote access is optional. Personal Cloud uses **Tailscale Serve** and never enables Tailscale
Funnel. Install Tailscale, sign in, then choose **Private remote access (Tailscale Serve)** in the
preferences step. The wizard offers buttons to install or sign in when Tailscale is missing. The
remote address is shown on the Ready step and can be copied from the tray menu.

## Troubleshooting

- **The window cannot reach the server:** open the tray menu and select **Restart Server**.
- **Startup problems:** review `%APPDATA%\PersonalCloud\logs\desktop.log` and `server.log`,
  or use **Open Logs** in the tray menu.
- **Setup needs to be repeated:** select **Setup / Change Storage** in the tray menu.
- **Port 3000 is already in use:** exit other Personal Cloud copies, then restart from the tray.
- **Uninstall:** Windows **Settings > Apps > Personal Cloud > Uninstall**. Settings, storage,
  logs, and backups are preserved by design.

## Light and dark

Every surface ships in both schemes: the web app, the desktop window, the setup wizard, the Server
Manager and the Android app.

- **Switch it:** the sun/moon button in the top bar, or **Settings → Appearance → Light or dark**
  (Dark, Light, System). The choice is saved with your account, so every device you sign in to
  follows it; `System` tracks the operating system and repaints when the OS flips.
- **Themes keep their identity.** All eight presets are drawn twice — Aurora, Midnight, Ocean,
  Forest, Sunset, Rose, Slate and Royal keep their hues on paper, with accents and status colours
  darkened so text clears AA on white.
- **Not an inversion.** On paper, elevation is a hairline and a short shadow instead of a glow, the
  page is `#f4f7fc` with white cards, and a custom accent is re-tinted for light surfaces.
- **Storage:** `user_settings.appearance_json` (theme, scheme, accent, background, radius, text size,
  glass, ambient, reduced motion) with a copy in `localStorage` so the first paint — including the
  sign-in screen — already uses the right scheme.
- The setup wizard and the Android connect screen have no account yet, so they follow the operating
  system (`prefers-color-scheme`) only.

## Android app

`android/` is a Capacitor 9 project that wraps the same interface in a native shell: the app asks
for your server address once, remembers it, and then runs the full Personal Cloud UI (both schemes
included) from your own server. Full instructions - requirements, build commands and how to change
the saved address - are in `docs/ANDROID.md`.

```powershell
npm run android:sync     # copy mobile/www into the Android project
npm run android:open     # open it in Android Studio
npm run android:build    # gradlew assembleDebug (needs the Android SDK)
```

## Run from source

Requirements: Windows 10/11 x64, Node.js 22.13 or newer, and npm.

```powershell
npm ci
npm run dev          # Express API on :3000 plus the Vite dev server with /api proxied
```

Open the printed Vite URL for hot reload, or `npm start` to serve the built application
from Express alone. `npm run controller` starts the standalone Server Controller and
`npm run manager` the Server Manager window.

## Code quality

The repository ships its lint and formatting configuration, so a clean checkout stays
consistent:

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint (flat config) over `server\`, `controller\`, `electron\`, `scripts\` and `web\src\`. |
| `npm run format` | Prettier over every JavaScript, JSX, JSON, YAML and CSS file. |
| `npm run format:check` | Verifies formatting without writing. |
| `npm test` | Backend, controller and controller-client smoke tests on disposable ports and storage roots. |

Editor defaults (UTF-8, two-space indentation, final newline) live in `.editorconfig`;
`.gitattributes` keeps line endings consistent for Windows scripts.

## Build the installer

Requirements: Windows 10/11 x64, Node.js 22.13 or newer, and npm.

```powershell
npm ci
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows.ps1 -Clean
```

The script generates the branded icons, runs the backend smoke test, builds the web
application, and produces both installers:

```text
release\Personal-Cloud-Setup-1.0.2-x64.exe
release\Personal-Cloud-Server-Manager-Setup-1.0.2-x64.exe
release\Personal-Cloud-Desktop-1.0.2-x64.zip
```

The ZIP is the file to hand over: it carries both per-user installers plus
`INSTALL.txt`, `SHA256SUMS.txt` and this README. After each packaging step the script
runs `npm run verify:bundle`, which opens the packaged `app.asar` and fails the build
if the version resolution, tray guard, renderer-crash recovery or Startup-shortcut
reconciliation are missing from the bundle.

Use `-SkipTests` to omit the smoke test or `-SkipInstall` when dependencies are already installed.
The installers are unsigned unless a code-signing certificate is configured for electron-builder.
`npm run dist:manager` builds only the Server Manager installer.

## Support

The Logic Forge - Personal Cloud 1.0.2
