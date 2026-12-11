# Personal Cloud

**Complete Project Documentation**

| Document property | Value |
| --- | --- |
| Application | Personal Cloud (package name `personal-cloud`) |
| Application version | 1.0.2 |
| Document version | 1.0 |
| Last updated | 4 December 2026 |
| Product owner / brand | The Logic Forge |
| Primary platform | Windows 10/11, 64-bit |
| Runtime | Node.js 22.5 or newer; modern Chromium/Edge browser |
| Source root | `D:\The Logic Forge` |
| Desktop application ID | `com.personalcloud.desktop` |
| Default local URL | `http://127.0.0.1:3000` |
| Default storage | `D:\MyCloudStorage` |
| Document audience | Owner, administrator, maintainer, and future developer |

> This document describes the application as implemented in the source tree at the time of packaging. It deliberately contains no passwords, JWT secrets, locker keys, session cookies, or other live credentials. Use `.env.example` as the configuration template and keep the real `.env` private.

---

## Contents

1. Project overview
2. Feature catalogue
3. System architecture
4. Technology stack
5. Repository structure
6. Installation and first run
7. Configuration reference
8. Storage and on-disk layout
9. Database schema
10. Authentication and security
11. API reference
12. Frontend routes and interface
13. Core workflows
14. Administration and maintenance
15. Desktop application
16. Operations scripts
17. Build and packaging
18. Verification and test checklist
19. Troubleshooting
20. Backup, restore, and migration
21. Known limitations and assumptions
22. UI/UX update change log
23. Appendix A: error and status codes
24. Appendix B: supported file kinds and previews
25. Appendix C: command quick reference

---

## 1. Project overview

Personal Cloud is a private, self-hosted file storage and browsing application. It is designed for a single Windows computer that acts as the cloud server. Files remain on storage owned by the operator, while the React web interface provides a familiar cloud-drive experience: upload, browse, search, preview, star, move, download, trash, restore, and permanently delete.

The backend always binds to loopback (`127.0.0.1`) by default. Optional remote access is provided by **Tailscale Serve**, which exposes the loopback service over private HTTPS to devices in the same tailnet. Tailscale Funnel, public port forwarding, public DNS, and wildcard CORS are intentionally not used.

The application includes two ways to run:

- **Browser/source mode** – `npm run dev` for development, `npm run build` plus `npm start` for production, or the PowerShell operation scripts for a background service-like process.
- **Windows desktop mode** – Electron provides a setup wizard, tray controls, backend process management, and an NSIS installer.

### 1.1 Goals

- Keep all file content and metadata under the operator's control.
- Provide a polished, responsive cloud-drive interface without subscriptions or third-party storage.
- Mirror the visible folder tree onto the physical storage drive so files remain understandable in Explorer.
- Protect the application with authentication, server-side sessions, same-origin protections, upload limits, and private-network access.
- Provide a separate encrypted Locker for files that must not appear in the normal library or drop folder.
- Support manual import from a Windows drop folder and adoption of files copied directly into the library folders.

### 1.2 Non-goals

- Public internet hosting.
- Multi-tenant account registration or team collaboration.
- File version history, collaborative editing, or real-time sync agents.
- Full-text search inside document content.
- Server-side antivirus scanning or content moderation.
- End-to-end encryption of every file. Only the Locker is encrypted at rest; normal library files are stored as ordinary files.

### 1.3 Design principles

- **Local first.** The database, file library, logs, and optional remote access are all anchored to the host machine.
- **Predictable storage.** What the UI shows should match what Explorer shows under `My Files`.
- **Defensive defaults.** Loopback binding, no CORS, no Funnel, HttpOnly cookies, ownership checks, and path validation.
- **Graceful recovery.** Trash retains metadata and content until permanent deletion; failed imports attempt to return the original file to the drop folder.
- **Single operator simplicity.** One administrator account is created at first run; the data model supports multiple users but there is no user-management UI.

## 2. Feature catalogue

### 2.1 Authentication and account

- Branded split-screen sign-in page with username/password, show/hide password control, and inline errors.
- Administrator account seeded from `ADMIN_USERNAME` and `ADMIN_PASSWORD` when the database contains no users.
- Bcrypt password hashing with cost factor 12 for user passwords. A dummy hash is used for unknown usernames to reduce timing differences.
- Sign-in rate limiting: 10 attempts per 15-minute window per client, returning HTTP 429 and code `rate_limited`.
- JWT session cookie (`mpc_session` by default) stored in an HttpOnly, SameSite=Lax cookie; `Secure` is added when the request is HTTPS.
- Server-side session records allow revocation. Changing the password revokes every other session.
- Active-session list with device icon, user agent, IP, creation time, last-seen time, current-device badge, individual revoke, and “Sign out other devices.”
- Automatic client-side sign-out after **5 minutes** without pointer, keyboard, touch, wheel, or scroll activity. The session is revoked before returning to the login page.
- Profile display name, optional email, and avatar. The avatar is cropped to a 320×320 JPEG in the browser and stored as a data URL with a 900,000-character API limit.

### 2.2 Dashboard

- Branded hero with typewriter greeting for “Welcome Back,” and the user's display name. The typing sequence restarts every 15 seconds without layout jump.
- Live summary of stored files and photos.
- “My Library” panel with folder rows, item counts, sizes, relative size bars, total stored size, and sorting by largest first, most files, or name A–Z.
- Photo Gallery showing the most recent previewable images, with an “Add a photo” tile and a link to the Photos view.
- Quick Actions: Upload, New folder, Locker, Photos, Update DB, and Recent.
- Locker quick action requests the PIN first and navigates to `/locker` after successful unlock.
- “Update DB” triggers the same import/index operation as the drop-folder workflow.
- Responsive layout that collapses into a single-column dashboard on smaller screens.

### 2.3 File browser

- Browse the cloud root (`My Files`) and any nested folder with breadcrumb navigation.
- Grid and list views with a persistent per-browser view preference.
- Sorting by name, modified date, size, or type; ascending or descending.
- Optional grouping by modification date.
- Search by file or folder name from the search route.
- Drag-and-drop uploads while browsing (browse mode only).
- Per-item menu: Preview, Open folder, Download, Add/Remove Starred, Rename, Move to…, Move to Locker, Duplicate, Move to Trash.
- Multi-select with Ctrl/Cmd/Shift behavior, Select all, and a selection bar.
- Bulk actions: add/remove Starred, download selected files as a ZIP, move selected items to Trash.
- Create folder in the current location, rename folder/file, move file/folder, duplicate file, and download file.
- File preview for images, video, audio, PDF, text-like files, and CSV/TSV tables.
- Preview navigation between files in the current list.
- Empty states, loading skeletons, retry states, and toast notifications.

### 2.4 Automatic library folders

- Four system folders are created lazily for each account: **Photos**, **Videos**, **Documents**, and **Audio**.
- Each folder has a stable `system_key` (`photos`, `videos`, `documents`, `audio`) so renames do not break routing or automatic filing.
- Existing top-level folders with matching names may be adopted instead of duplicated.
- Uploads made at the cloud root are automatically filed by kind:
  - image → Photos
  - video → Videos
  - document → Documents
  - audio → Audio
  - archive/other → root (`My Files`)
- Uploads made inside an explicitly selected folder remain in that folder.
- Category views (`/photos`, `/videos`, `/documents`, `/audio`) show all files of that kind across the cloud, including files that predate automatic filing.
- The physical folder tree under `My Files` mirrors the database folder tree.

### 2.5 Recent, Favorites, Search, and Trash

- **Recent Files** lists recently accessed or updated files, ordered by `accessed_at` then `updated_at`.
- **Favorites/Starred** lists starred files and folders.
- **Search** matches file and folder names case-insensitively with escaped `LIKE` wildcards.
- **Trash** lists files and folders whose own `trashed_at` is set but which are not inside a separately trashed parent.
- Restore a file to its original folder when possible; otherwise restore to `My Files` with a warning.
- Restore a folder with its contents, renaming on collision when necessary.
- Permanently delete a single file/folder or empty the entire trash. Permanent deletion removes metadata and stored content immediately.
- Trash summary shows item count, folder count, and restorable file size.

### 2.6 Locker

- Hidden system folder whose files are encrypted at rest as `.pclk` files under `<STORAGE_ROOT>\blobs\locker`.
- Locker contents are not mirrored into `My Files` or the Update DB drop folder.
- PIN unlock flow with the initial PIN **1234**; administrators can change it to any 4–12 digit PIN in Settings.
- Short-lived signed locker token (30 minutes) stored in `sessionStorage`, required for every locker API call and for locker preview/download URLs.
- Leaving `/locker` immediately clears the token, so other pages always see the Locker as locked.
- Manual “Lock” action with a short lock animation.
- Upload directly into the Locker, or move existing files in via “Move to Locker.”
- Categories: All, Photos, Videos, Documents, Audio, and Other, each with counts.
- Grid/list views, Select all, selection bar, individual preview/download/move-out/delete.
- Bulk download (one download per selected protected file), bulk move to `My Files`, and bulk permanent delete.
- Protected files are deleted immediately and are not moved to Trash.
- AES-256-GCM encryption with a random 96-bit IV per file, authentication tag, and a 32-byte key stored in `<DATA_DIR>\.locker-key`.
- Locker vault marker `<STORAGE_ROOT>\blobs\locker.vault` records type, version, owner, folder ID, file count, byte count, and update time.

### 2.7 Settings

- Collapsible dropdown sections: Profile & security, Appearance, Admin controls (admin only), Active sessions, and About this cloud.
- Profile photo upload with crop/resize, display name, optional email, read-only username, and joined/last-sign-in details.
- Password change with current-password verification and automatic revocation of other sessions.
- Locker PIN change (admin only) with current PIN, new PIN, and confirmation.
- Appearance: default grid/list view and compact density.
- Admin controls: storage location, Update DB drop folder, migration checkbox, rescan/Update DB action, maximum upload size, and session length.
- Folder picker dialog for choosing storage/drop folders, including creating a new directory.
- Active session management.
- About panel with disk free/total space, database size/status, Node version, uptime, upload limit, environment, storage root, library root, drop folder, database path, server time, and writability badge.

### 2.8 Desktop and remote access

- Electron setup wizard for storage folder and initial administrator account.
- Setup password policy for the desktop wizard: at least 12 characters with uppercase, lowercase, and a number.
- Backend process managed by Electron and started on loopback port 3000.
- Closing the main window hides it to the system tray; tray menu can reopen, open storage, restart the server, or exit.
- Single-instance lock prevents duplicate desktop instances.
- Tailscale detection, connection state, MagicDNS hostname, Serve status, configure, and disable controls exposed by the desktop API.
- Tailscale Serve configuration uses `tailscale serve --bg --https=443 http://127.0.0.1:3000`; Funnel is never enabled.

### 2.9 Visual and accessibility details

- Midnight Pro visual theme: near-black layered surfaces (`#050816` page, `#0B1220` navigation, `#0F172A` cards, `#16213B` hover), 18 px card radius, soft shadows, a single cyan → blue → violet gradient, muted ambient orbs, and glass category-coloured icon tiles.
- Collapsible desktop sidebar rail; off-canvas drawer on phones/tablets.
- Sticky top bar with route-aware search and account controls.
- Keyboard Escape closes the mobile drawer and dialogs.
- Focus-visible styling, ARIA labels, roles for tabs/radiogroups, `aria-expanded`, `aria-current`, and live toast regions.
- Respects reduced-motion preferences in the stylesheet where animations are applied.
- Responsive breakpoints cover phone, tablet, medium desktop, and wide desktop. The header can hide identity copy between approximately 901–1180 px to preserve a single row.
- Global scroll reset and page transition on route changes.

## 3. System architecture

### 3.1 High-level topology

```text
Browser or Electron window
        |
        | HTTP(S), same-origin relative /api requests
        v
React 19 single-page application (Vite build, served from web/dist/)
        |
        | /api
        v
Express 4 application on 127.0.0.1:3000
        |
        +--> Authentication, sessions, CSRF/origin guard, Helmet headers
        +--> Browse, upload, file, folder, trash, locker, system routes
        +--> SQLite metadata database (node:sqlite, WAL)
        +--> Storage root
               +--> My Files\...             normal visible library
               +--> blobs\locker\*.pclk      encrypted Locker vault
               +--> .uploads\                temporary upload parts and locker cache
               +--> db\                      Update DB drop folder
               +--> data\cloud.db            database (default location)
               +--> data\.jwt-secret         generated JWT secret fallback
               +--> data\.locker-key         Locker encryption key
               +--> data\logs\               origin-block diagnostics and server logs
```

### 3.2 Request flow

1. The browser loads the React SPA. In development, Vite serves the UI on `127.0.0.1:5173` and proxies `/api` to `127.0.0.1:3000`. In production, Express serves `web/dist/` and the API from the same origin.
2. Every API request includes the HttpOnly session cookie automatically (`credentials: 'same-origin'`).
3. `requireAuth` verifies the JWT and checks that the referenced server-side session exists and is not revoked.
4. Route handlers enforce ownership by querying with both item ID and `owner_id`.
5. File content is resolved through `resolveStoragePath`, which prevents path traversal outside the storage root.
6. Responses use JSON except preview/download streams and the bulk ZIP stream.
7. Errors are normalized to `{ "error": { "message": "...", "code": "..." } }`.

### 3.3 Backend responsibilities

- Serve the production SPA with long-lived caching for hashed assets and no-cache for `index.html`.
- Seed the first administrator and create user settings, automatic folders, and the Locker system folder.
- Maintain SQLite schema and additive migrations.
- Mirror folder and file changes to the physical storage tree.
- Enforce upload size/count limits, free-space checks, and filename sanitization.
- Stream previews/downloads with HTTP Range support for seeking.
- Encrypt/decrypt Locker files and issue short-lived locker tokens.
- Run drop-folder imports and in-place library indexing.
- Persist administrative preferences in `app_settings` so they survive restarts.

### 3.4 Frontend responsibilities

- Provide routing, protected routes, session bootstrapping, toasts, refresh notifications, upload queue, and locker unlock state.
- Render all file/folder views and management dialogs.
- Maintain user preferences (view mode, grouping, collapsed sidebar) in `localStorage`.
- Keep the locker token in `sessionStorage` and clear it on route exit.
- Handle idle logout, route transitions, and responsive navigation.
- Use relative API URLs so the same build works locally and through Tailscale Serve.

### 3.5 Single-origin and proxy design

- Express sets `trust proxy` to `loopback`, so proxy headers are trusted only from the local machine.
- Same-origin write checks compare the browser `Origin` host/protocol with `Host` or `X-Forwarded-Host`, or accept the browser-controlled `Sec-Fetch-Site: same-origin` signal.
- Rejected cross-origin writes are logged to `<DATA_DIR>\logs\origin-blocked.log` and return HTTP 403 with `origin_blocked`.
- No CORS middleware is configured; relative API paths avoid cross-origin requests entirely.
- `helmet` sets CSP, HSTS, referrer policy, and cross-origin resource policy. `crossOriginEmbedderPolicy` is disabled for media/PDF compatibility.

## 4. Technology stack

### 4.1 Runtime and platform

| Component | Version / requirement | Purpose |
| --- | --- | --- |
| Node.js | `>=22.5.0` | Server runtime, Electron-as-Node backend, built-in `node:sqlite` |
| npm | Current bundled npm | Dependency installation and scripts |
| Windows | Windows 10/11 x64 | Primary supported host and installer target |
| Browser | Modern Chromium, Edge, Firefox, Safari | Web interface |
| Tailscale | Current Windows client | Optional private HTTPS remote access via Serve |

### 4.2 Production dependencies

| Package | Declared version | Role |
| --- | --- | --- |
| `archiver` | `^7.0.1` | Streaming multi-file ZIP downloads |
| `bcryptjs` | `^3.0.2` | Password and Locker PIN hashing |
| `cookie-parser` | `^1.4.7` | Session cookie parsing |
| `dotenv` | `^17.2.3` | `.env` loading |
| `express` | `^4.21.2` | HTTP API and static SPA hosting |
| `express-rate-limit` | `^8.2.1` | Login attempt throttling |
| `helmet` | `^8.1.0` | Security headers and CSP |
| `jsonwebtoken` | `^9.0.2` | Signed session JWTs |
| `lucide-react` | `^0.553.0` | Interface icon set |
| `mime-types` | `^3.0.1` | MIME lookup for uploads and previews |
| `multer` | `^2.0.2` | Multipart upload handling to temporary files |
| `react` | `^19.2.0` | UI library |
| `react-dom` | `^19.2.0` | DOM renderer |
| `react-router-dom` | `^7.9.6` | Client-side routing |

### 4.3 Development dependencies

| Package | Declared version | Role |
| --- | --- | --- |
| `@vitejs/plugin-react` | `^5.1.1` | React support in Vite |
| `concurrently` | `^9.2.1` | Runs API and web dev servers together |
| `electron` | `^45.4.1` | Desktop shell |
| `electron-builder` | `^26.18.0` | Windows NSIS packaging |
| `vite` | `^7.2.2` | Frontend dev server and production build |

### 4.4 Browser storage keys

| Key | Storage | Purpose |
| --- | --- | --- |
| `pc.lockerToken` | `sessionStorage` | Locker token and expiry |
| `pc.sidebarCollapsed` | `localStorage` | Sidebar rail preference |
| `mpc:view` | `localStorage` | Grid/list preference |
| `mpc:groupByDate` | `localStorage` | Date grouping preference |

### 4.5 Database technology

- Node's built-in `node:sqlite` `DatabaseSync` API.
- WAL journal mode for concurrent read/write friendliness.
- Foreign keys enabled.
- Busy timeout of 5,000 ms.
- Additive schema migration via `PRAGMA table_info` and `ALTER TABLE` for missing columns.
- Synchronous transactions wrap multi-row trash/restore operations.

## 5. Repository structure

```text
The Logic Forge\
├── .editorconfig                 editor defaults (UTF-8, LF, two spaces)
├── .env.example                  configuration template (no real secrets)
├── .gitattributes                line endings and binary file rules
├── .gitignore                    ignores node_modules, web\dist, data, release, logs
├── .prettierignore               files the formatter must not touch
├── .prettierrc.json              Prettier formatting rules
├── eslint.config.js              ESLint flat config for server, desktop and web
├── jsconfig.json                 editor IntelliSense settings (no build step)
├── package.json                  scripts, dependencies, Electron build config
├── package-lock.json             locked dependency graph
├── README.md                     quick start, install and build guide
├── electron-builder.manager.yml  second installer (Server Manager)
├── electron\
│   ├── main.js                   Electron main process, tray, backend, Tailscale
│   ├── controller-client.js      loopback client for the controller API
│   ├── preload.js                contextBridge desktop API
│   ├── setup.html                first-run setup wizard
│   ├── setup-preload.cjs         setup wizard bridge
│   └── status-preload.cjs        splash window bridge
├── server\
│   ├── index.js                  Express app, security middleware, startup
│   ├── config.js                 env paths, limits, directory helpers
│   ├── db.js                     SQLite open, schema, migrations, seed admin
│   ├── security-utils.js         origin checks and shared security helpers
│   ├── middleware\
│   │   └── auth.js               JWT/session auth and user serialization
│   ├── routes\
│   │   ├── auth.js               login, logout, profile, password, sessions
│   │   ├── browse.js             folder/file listing, search, filters, paging
│   │   ├── upload.js             multipart upload and auto-filing
│   │   ├── files.js              metadata, rename, move, copy, trash, ZIP, streams
│   │   ├── folders.js            create, rename, move, star, trash, bulk
│   │   ├── trash.js              list, restore, permanent delete, empty
│   │   ├── system.js             stats, imports, storage admin, settings, activity
│   │   └── locker.js             PIN unlock, locker files, move in/out, delete
│   └── lib\
│       ├── activity.js           activity log helper
│       ├── autoFolders.js        Photos/Videos/Documents/Audio system folders
│       ├── errors.js             HttpError and response helpers
│       ├── importer.js           drop-folder import and library indexing
│       ├── locker.js             AES-256-GCM vault, PIN, token, cache
│       ├── media.js              MIME/kind, sanitization, serialization, paths
│       ├── storage.js            physical folder mirroring and layout migration
│       ├── storageLocation.js    runtime storage relocation and migration
│       └── trash.js              trash/restore/permanent deletion logic
├── web\                          React front end (self-contained)
│   ├── index.html                SPA shell and theme metadata
│   ├── vite.config.js            Vite dev server, /api proxy, build settings
│   ├── public\                   static icons such as cloud-mark.svg
│   ├── dist\                     generated production build (not committed)
│   └── src\
│       ├── App.jsx               route table and protected route wrapper
│       ├── main.jsx              React root and context providers
│       ├── theme.css             one stylesheet: base, glass, forge and midnight layers
│       ├── components\           shell, navigation, browser, previews, dialogs
│       ├── context\              Auth, Locker, Refresh, Toast providers
│       ├── hooks\
│       │   └── useIdleLogout.js  five-minute inactivity sign-out
│       ├── lib\
│       │   ├── api.js            API client, upload XHR, ZIP download
│       │   └── format.js         byte/date/plural formatting
│       └── pages\                Dashboard, Files, Folder, library, settings...
├── data\                         local runtime data (not committed)
│   ├── db\                       project-local cloud.db, .jwt-secret, .locker-key
│   ├── logs\                     server logs plus logs\dev for build/QA logs
│   ├── certs\                    local TLS test certificates
│   └── cache\                    downloaded installers and speed-test files
├── controller\                   Server Controller (API 3102, Web Manager 3101)
├── manager-web\                  Server Manager page served by the controller
├── manager-desktop\              separate Server Manager desktop app
├── scripts\
│   ├── build-windows.ps1         full installer pipeline
│   ├── configure-tailscale-serve.ps1
│   ├── generate-icons.ps1
│   ├── install-startup-task.ps1
│   ├── make-desktop-zip.mjs      bundles both installers into release\Personal-Cloud-Desktop-<version>-x64.zip
│   ├── repair-tailscale.ps1      diagnose the Tailscale daemon and restart it when its local API is dead
│   ├── smoke-test.mjs            backend health/build/shutdown test
│   ├── start-cloud.ps1
│   ├── stop-cloud.ps1
│   ├── verify-bundle.mjs         inspects the packaged app.asar for the desktop fixes
│   └── dev\
│       ├── audit-mobile.mjs             responsive layout audit
│       ├── controller-client-smoke.mjs  controller client contract test
│       ├── controller-smoke.mjs         controller lifecycle test
│       └── controller-smoke-backend\    fake backend used by both tests
├── build\                        installer resources (icon.ico, installer.nsh)
├── docs\
│   ├── BACKUP_RESTORE.md
│   ├── DESKTOP_INSTALLATION.md
│   ├── INSTALLATION.md
│   ├── MIGRATION_GUIDE.md
│   ├── PROJECT_DOCUMENTATION.md  this document (Word edition beside it)
│   ├── README.md
│   ├── SECURITY.md
│   ├── SERVER_MANAGER.md
│   ├── TAILSCALE_SETUP.md
│   └── TROUBLESHOOTING.md
├── logo-animation\               logo reveal source (rendered stills are ignored)
└── release\                      generated installer output (not committed)

```

### 5.1 Project package configuration

The root package intentionally uses `"type": "module"`, so server and Electron main-process files use ES module syntax. `electron/preload.js` uses CommonJS `require` because Electron preload scripts run in a CommonJS context.

The `build` section of `package.json`:

- `appId`: `com.personalcloud.desktop`
- `productName`: `Personal Cloud`
- `asar`: `true`
- Output directory: `release`
- Packaged files: `web/dist/**/*`, `electron/**/*`, `server/**/*`, `package.json`
- Extra resources: `scripts` copied to `resources/scripts`
- Windows target: NSIS x64
- NSIS: assisted installer, selectable install directory, per-user install, desktop and Start Menu shortcuts, do not delete app data on uninstall

### 5.2 Files intentionally absent from the delivered ZIP

The project ZIP is built by `d:\pc-audit\make-project-zip.ps1` and excludes:

- every `node_modules` directory
- every `data` directory
- `.git`
- `.env` and every `.env.*` variant, including `.env.example`
- generated build output: `release`, `dist`, `.vite`, `web\dist`, `manager-web\dist`
- captured screenshots and diagnostics: `ui-screenshots`, `.ts-diag`
- rendered animation assets: `logo-animation\stills`

Excluding `data` is important because the default runtime data directory can contain `cloud.db`, `.jwt-secret`, `.locker-key`, certificate material, and logs. The ZIP contains source and documentation only: the installer is rebuilt with `npm run dist`, the bundle with `npm run build`, and screenshots/stills are regenerated by their own scripts. A current build packs 137 files from 2.01 MB of source into a 0.68 MB archive, so the recipient runs the documented `npm install` and `npm run build` steps from section 6 before starting the server.

## 6. Installation and first run

### 6.1 Prerequisites

- Windows 10 or 11, 64-bit.
- Node.js 22.5 or newer, including npm. Verify with `node --version` and `npm --version`.
- A writable data drive/folder. The default is `D:\MyCloudStorage`; if D: is unavailable, choose another absolute path.
- Optional: Tailscale on the host and any client devices for private remote access.

### 6.2 Install dependencies

```powershell
cd "D:\The Logic Forge"
npm install
```

### 6.3 Create the environment file

Copy `.env.example` to `.env` and set a strong `JWT_SECRET` and an initial `ADMIN_PASSWORD`:

```powershell
Copy-Item -LiteralPath ".env.example" -Destination ".env"
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Paste the generated value into `JWT_SECRET`. Set `ADMIN_PASSWORD` to a strong password. These values are read only when the database has no users; changing `ADMIN_PASSWORD` later does not reset an existing account.

### 6.4 Run in development

```powershell
npm run dev
```

This starts:

- API: `node --watch server/index.js` on `http://127.0.0.1:3000`
- Web: Vite on `http://127.0.0.1:5173`
- Vite proxies `/api` to the API so cookies remain same-origin.

Open `http://127.0.0.1:5173`, sign in with the seeded administrator, and change the password from Settings → Profile & security.

### 6.5 Build and run production

```powershell
npm run build
npm start
```

Open `http://127.0.0.1:3000`. Express serves `web/dist/index.html` for client routes and returns a helpful 503 page if the frontend has not been built.

### 6.6 Desktop run

```powershell
npm run build
npm run desktop
```

The Electron app starts the backend as a child process using `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. On first run it shows the setup wizard; after setup it opens the dashboard and keeps a tray icon available.

### 6.7 Windows installer

```powershell
npm run dist
```

The NSIS installer is written under `release\`, typically:

```text
release\Personal-Cloud-Setup-1.0.2-x64.exe
```

`npm run dist:manager` (or `scripts\build-windows.ps1`, which runs both) also
writes `release\Personal-Cloud-Server-Manager-Setup-1.0.2-x64.exe`. The version in
the file name comes from `package.json`; `npm.cmd version <x.y.z> --no-git-tag-version`
is enough to retag the next build.

`npm run dist:zip` bundles both installers, `INSTALL.txt`, `SHA256SUMS.txt` and
`README.md` into `release\Personal-Cloud-Desktop-1.0.2-x64.zip`. `npm run verify:bundle`
opens the packaged `app.asar` of `release\win-unpacked` and fails when the runtime
version resolution (`readAppVersion`/`readControllerVersion`), tray guard,
renderer-crash recovery or Startup-shortcut reconciliation are missing; the build
script runs it after each packaging step. Neither the app nor the manager installs
`package.json` in a place the code can read at runtime, which is why the version now
travels through `APP_VERSION` and `PERSONAL_CLOUD_VERSION`.

### 6.8 First-run initialization sequence

On startup the server:

1. Resolves and creates storage/data/blob/temp/import directories.
2. Migrates a legacy project-local `data\db\cloud.db` (or the older `data\cloud.db`) to the standard data directory when applicable.
3. Loads `JWT_SECRET` from the environment or `.jwt-secret`; generates a 48-byte random secret if neither exists.
4. Opens SQLite, enables WAL/foreign keys/busy timeout, and creates or upgrades the schema.
5. Seeds the administrator when `users` is empty. If no `ADMIN_PASSWORD` is configured, startup fails with a clear instruction.
6. Applies saved runtime storage, upload, and session preferences from `app_settings`.
7. Creates automatic folders and warms the Locker vault for every existing user.
8. Ensures a Locker PIN exists, clears the Locker preview cache, and mirrors stale file paths into the friendly `My Files` layout.
9. Removes abandoned upload fragments older than six hours.
10. Starts listening on the configured host/port and prints local URL, storage, database, and Tailscale guidance.

### 6.9 Health check

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
```

Expected shape:

```json
{
  "status": "ok",
  "app": "Personal Cloud",
  "version": "1.0.2",
  "storageWritable": true,
  "time": "2026-11-21T00:00:00.000Z"
}
```

`version` is the installed application version: `server/config.js` reads
`APP_VERSION` (passed by the Server Controller) and falls back to `package.json`,
so `/api/health` can never report a stale hardcoded number.

## 7. Configuration reference

### 7.1 Environment variables

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `HOST` | `127.0.0.1` | Recommended | Bind address. Keep loopback; do not use `0.0.0.0` for remote access. |
| `PORT` | `3000` | No | Backend HTTP port. |
| `DATA_DIR` | `<STORAGE_ROOT>\data` | No | Metadata directory containing `cloud.db`, `.jwt-secret`, `.locker-key`, and logs. |
| `STORAGE_ROOT` | `D:\MyCloudStorage` | Recommended | Root for the library, vault, uploads, and default drop folder. |
| `IMPORT_DIR` | `<STORAGE_ROOT>\db` | No | Folder scanned by Update DB. Must not be inside `DATA_DIR` or `blobs`. |
| `ADMIN_USERNAME` | `admin` | First run | Username seeded when no users exist. |
| `ADMIN_PASSWORD` | empty | First run | Password for the seeded administrator. Must be present when the database is empty. |
| `JWT_SECRET` | generated file | Recommended | At least 32 characters. If absent/short, `<DATA_DIR>\.jwt-secret` is created with a 48-byte random value. |
| `SESSION_DAYS` | `7` | No | Session lifetime in days. Admin UI range is 1–365. |
| `COOKIE_NAME` | `mpc_session` | No | Session cookie name. |
| `MAX_UPLOAD_MB` | `2048` | No | Per-file upload limit in MB. Admin UI range is 1–20,480. |

### 7.2 Runtime preferences stored in the database

| `app_settings` key | Written by | Effect |
| --- | --- | --- |
| `storageRoot` | Admin storage change | Reapplied at startup; overrides `STORAGE_ROOT`. |
| `importDir` | Admin storage change | Reapplied at startup; overrides `IMPORT_DIR`. |
| `maxUploadMb` | Admin limits | Applies to the next upload (no restart); overrides `MAX_UPLOAD_MB`. |
| `sessionDays` | Admin limits | Reapplied at startup; overrides `SESSION_DAYS`. |
| `lockerPinHash` | Locker initialization/PIN change | Bcrypt hash of the 4–12 digit PIN. |
| `lockerPinChanged` | PIN change | `0` means the default PIN 1234 is still in use; `1` means changed. |

### 7.3 Fixed server limits

| Constant | Value | Meaning |
| --- | --- | --- |
| `MAX_FILES_PER_UPLOAD` | 25 | Maximum files accepted in one multipart request. |
| Login rate limit | 10 per 15 minutes | Per-client sign-in attempts. |
| Bulk operation limit | 500 | Maximum IDs per bulk file/folder/locker operation. |
| Bulk ZIP limit | 500 | Maximum files in one generated archive. |
| Import phase limit | 1,000 | Maximum files moved/indexed per Update DB phase. |
| Import walk depth | 16 | Drop-folder recursion guard. |
| Library index depth | 24 | In-place library scan guard. |
| Storage relocation limit | 20,000 | Maximum files moved during one storage-root change. |
| Free-space reserve | 64 MB | Upload/import requires incoming bytes plus 64 MB to fit. |
| Locker token lifetime | 30 minutes | Signed locker access token. |
| Locker PIN length | 4–12 digits | Numeric only. |
| Idle logout | 5 minutes | Client inactivity logout. |
| Avatar data URL limit | 900,000 characters | Server validation limit. |
| Avatar output | 320×320 JPEG, quality 0.86 | Browser-side crop. |

### 7.4 Validation rules

- Display name: 1–60 characters.
- Email: optional, but if supplied must match a basic email pattern.
- Password: 8–128 characters; must differ from the current password.
- Folder name: non-empty, maximum 120 characters before sanitization/collision handling.
- Storage/drop folder: absolute path, not a drive root, created if needed, and proven writable.
- Upload limit: integer 1–20,480 MB.
- Session length: integer 1–365 days.
- Locker PIN: 4–12 digits.
- File/folder names are sanitized for Windows-invalid characters, control characters, trailing dots/spaces, reserved device names, and length.

## 8. Storage and on-disk layout

### 8.1 Default directories

| Path | Purpose | Back up? |
| --- | --- | --- |
| `D:\MyCloudStorage` | Default storage root. | Yes |
| `D:\MyCloudStorage\My Files` | Visible library root; mirrors the UI folder tree. | Yes |
| `D:\MyCloudStorage\My Files\Photos` | Auto-filed images. | Yes |
| `D:\MyCloudStorage\My Files\Videos` | Auto-filed videos. | Yes |
| `D:\MyCloudStorage\My Files\Documents` | Auto-filed documents. | Yes |
| `D:\MyCloudStorage\My Files\Audio` | Auto-filed audio. | Yes |
| `D:\MyCloudStorage\My Files\<custom>` | User-created folders and nested folders. | Yes |
| `D:\MyCloudStorage\blobs\locker` | Encrypted Locker files (`*.pclk`). | Yes |
| `D:\MyCloudStorage\blobs\locker.vault` | Locker metadata marker. | Yes |
| `D:\MyCloudStorage\.uploads` | Temporary multipart parts and locker preview cache. | No |
| `D:\MyCloudStorage\db` | Default Update DB drop folder. | Normally no; may contain pending imports. |
| `D:\MyCloudStorage\data` | Default metadata directory. | Yes |
| `D:\MyCloudStorage\data\cloud.db` | SQLite database. | Yes, with WAL/SHM when live |
| `D:\MyCloudStorage\data\.jwt-secret` | Generated JWT secret when no env secret is used. | Yes, if sessions should survive restore |
| `D:\MyCloudStorage\data\.locker-key` | 32-byte Locker encryption key. | **Yes — without it Locker files are unrecoverable** |
| `D:\MyCloudStorage\data\logs` | Origin-block diagnostics and optional server logs. | Optional |
| `<project>\dist` | Vite production build. | Rebuildable |
| `<project>\release` | Electron installer output. | Rebuildable |
| `%APPDATA%\PersonalCloud` | Electron config and setup marker (desktop mode). | Yes, for desktop settings |
| `%APPDATA%\PersonalCloud\data` | Default desktop-mode data directory. | Yes |
| `%APPDATA%\PersonalCloud\desktop.json` | Desktop storage, data, admin username, Tailscale URL. | Yes |

### 8.2 Library mirroring rules

- `My Files` is the cloud root and corresponds to `folder_id = NULL`.
- Every real nested folder adds one path segment under `My Files`.
- Folder and file names are sanitized for the Windows filesystem.
- If a physical name already exists, a numeric suffix such as ` (1)` is added to the disk name while the database keeps the display row consistent.
- Renaming or moving a file/folder updates the database and then moves the physical item through `syncFileStorage` / `syncFolderStorage`.
- Empty, non-managed directories are pruned after moves; managed library folders are preserved.
- A startup migration re-homes legacy `blobs\YYYY\MM\<uuid>` files into the friendly tree. It is idempotent and only moves rows whose paths are stale.
- `resolveStoragePath` resolves every relative path and rejects anything outside the storage root with `invalid_path`.

### 8.3 Locker file format

Each Locker item is a binary `.pclk` container. New files use the PCLK2 layout;
containers written by earlier versions (PCLK1) are still read.

```text
PCLK2  magic "PCLK2" (5) | IV (12) | metadata length (4, big endian)
       | metadata IV (12) | metadata tag (16) | metadata ciphertext (N)
       | payload ciphertext (M) | payload tag (16)

PCLK1  magic "PCLK1" (5) | IV (12) | payload ciphertext (M) | tag (16)
```

- The PCLK2 metadata block is an encrypted JSON object `{ name, mime, kind, size, addedAt }`.
  It lets the Locker rebuild the original name and type after a database row is lost.
- Key: 32 random bytes in `<DATA_DIR>\.locker-key`, file mode `0600` where supported.
  The server also tries the key kept beside the vault (`<STORAGE_ROOT>\data\.locker-key`)
  and other Personal Cloud profile folders, because one `blobs\locker` folder can be
  shared by more than one installation (for example the desktop app and a dev server).
- Moving a normal file into the Locker encrypts it, updates the row to `locked = 1`,
  deletes the plaintext source, and prunes empty directories.
- Moving a Locker file out decrypts it into the library folder that matches its kind
  (Photos, Videos, Documents, Audio) or `My Files`, sets `locked = 0`, deletes the
  encrypted source, and removes the cached preview.
- "Update" on the Locker page re-indexes orphan `.pclk` files, restores lost names from
  the encrypted metadata or a sibling index, sniffs decrypted content to repair missing
  types, and renames entries whose name was only a guess. The same repair runs once in
  the background at server startup when such entries exist.
- On read, the server validates the magic, reads the IV and tag, decrypts to
  `.uploads\locker-cache\<file-id>.cache`, and serves that cached copy with Range support.
  The cache is invalidated on restore/delete and cleared on server startup.

### 8.4 Drop folder and library indexing

The Update DB operation has two phases:

1. **Drop-folder import**
   - Scans `IMPORT_DIR` recursively (depth 16, maximum 1,000 files).
   - Ignores hidden/dot files, `desktop.ini`, `Thumbs.db`, `ehthumbs.db`, `.DS_Store`, Office lock files beginning `~$`, and app-protected directories.
   - Moves files into the matching auto-folder (or `My Files` for archive/other), flattens subdirectories, and records an `import` activity.
   - On a database/import failure after a move, attempts to put the original file back in the drop folder.
   - Prunes empty subdirectories.
2. **Library indexing**
   - Scans `<STORAGE_ROOT>\My Files` (depth 24, maximum 1,000 files).
   - Adds metadata rows for files copied directly into the library with Explorer.
   - Does not move, rename, duplicate, or rewrite files.
   - Maps a file to a database folder when its relative directory matches a live folder path.
   - Skips paths already present in the database, making repeated runs safe.
   - Records `index` activity for each adopted file.

### 8.5 Storage relocation

An administrator can change the storage root and drop folder from Settings → Admin controls without editing `.env`.

1. Paths must be absolute, not a drive root, and writable.
2. The new root is created with `My Files`, `blobs\locker`, and the drop folder.
3. Unless “Move existing files to the new storage location” is cleared, the server moves the library and encrypted Locker vault to the new root, preserving relative paths. The drop folder is also moved when it changed.
4. Files are moved with rename, falling back to copy+delete across volumes (`EXDEV`).
5. Collisions at the destination are skipped and reported.
6. The operation is capped at 20,000 scanned/moved/failed files.
7. The selected paths are saved in `app_settings` and re-applied at startup.
8. **The metadata database itself does not move.** Its path is shown in Settings and remains wherever it was first opened.

## 9. Database schema

The database is SQLite at `DATA_DIR\cloud.db`. All timestamps are ISO-8601 strings. IDs are UUID strings unless noted.

### 9.1 `users`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `username` | TEXT UNIQUE NOCASE | Login name |
| `password_hash` | TEXT | bcrypt hash, cost 12 |
| `display_name` | TEXT | Shown in UI |
| `email` | TEXT | Optional |
| `avatar_url` | TEXT | Data URL, optional |
| `avatar_color` | TEXT | Default `#168BFF` |
| `role` | TEXT | Default `admin` |
| `created_at` | TEXT | Creation timestamp |
| `updated_at` | TEXT | Last profile update |
| `last_login_at` | TEXT | Last successful login |

### 9.2 `sessions`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID referenced as JWT `sid` |
| `user_id` | TEXT FK | `users.id`, cascade delete |
| `ip` | TEXT | Client IP if available |
| `user_agent` | TEXT | Truncated to 400 chars |
| `created_at` | TEXT | Session start |
| `last_seen_at` | TEXT | Updated when older than 5 minutes |
| `revoked_at` | TEXT | Null while active |

### 9.3 `folders`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `owner_id` | TEXT FK | `users.id`, cascade delete |
| `name` | TEXT | Sanitized display name |
| `system_key` | TEXT | `photos`, `videos`, `documents`, `audio`, `locker`, or null |
| `parent_id` | TEXT FK | Self-reference, cascade delete |
| `starred` | INTEGER | 0/1 |
| `created_at` | TEXT | Creation timestamp |
| `updated_at` | TEXT | Last change |
| `trashed_at` | TEXT | Null when active |
| `trashed_with` | TEXT | Root folder ID for inherited trash state |
| `original_parent_id` | TEXT | Original parent before trash |

The Locker is represented by a folder row with `system_key = 'locker'`, but its files are stored in the encrypted vault and all browse/folder queries exclude it.

### 9.4 `files`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `owner_id` | TEXT FK | `users.id`, cascade delete |
| `name` | TEXT | Display name |
| `stored_name` | TEXT | Name/path component on disk |
| `rel_path` | TEXT | POSIX-style path relative to storage root |
| `mime_type` | TEXT | Detected MIME |
| `ext` | TEXT | Lower-case extension without dot |
| `size` | INTEGER | Bytes |
| `kind` | TEXT | `image`, `video`, `audio`, `document`, `archive`, `other` |
| `folder_id` | TEXT FK | `folders.id`, null for root; cascade delete |
| `starred` | INTEGER | 0/1 |
| `locked` | INTEGER | Added by migration; 1 means encrypted Locker file |
| `created_at` | TEXT | Creation timestamp |
| `updated_at` | TEXT | Last metadata/storage change |
| `accessed_at` | TEXT | Last preview/download access, throttled updates |
| `trashed_at` | TEXT | Null when active |
| `trashed_with` | TEXT | Root folder ID for inherited trash state |
| `original_folder_id` | TEXT | Original folder before trash |

### 9.5 `user_settings`

| Column | Type | Notes |
| --- | --- | --- |
| `user_id` | TEXT PK/FK | `users.id`, cascade delete |
| `theme` | TEXT | Default `dark` |
| `compact` | INTEGER | 0/1 compact density |
| `default_view` | TEXT | `grid` or `list` |
| `updated_at` | TEXT | Last preference change |

### 9.6 `activity_logs`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `user_id` | TEXT | Owner |
| `action` | TEXT | e.g. login, upload, import, index, trash, restore, download |
| `item_type` | TEXT | file, folder, account, system, trash |
| `item_id` | TEXT | Optional item ID |
| `item_name` | TEXT | Optional display name |
| `detail` | TEXT | Optional JSON detail |
| `created_at` | TEXT | Event timestamp |

`activity_logs` is not foreign-keyed to users, so history survives account deletion. There is no automatic retention/purge job.

### 9.7 `app_settings`

| Column | Type | Notes |
| --- | --- | --- |
| `key` | TEXT PK | Setting name |
| `value` | TEXT | Setting value |
| `updated_at` | TEXT | Last change |

Used for runtime paths, limits, Locker PIN hash, and whether the default PIN has been changed.

### 9.8 Indexes

- `idx_files_folder` on `(owner_id, folder_id, trashed_at)`
- `idx_files_kind` on `(owner_id, kind, trashed_at)`
- `idx_files_name` on `(owner_id, name)`
- `idx_files_starred` on `(owner_id, starred)`
- `idx_files_updated` on `(owner_id, updated_at)`
- `idx_files_trashed` on `(owner_id, trashed_at)`
- `idx_folders_parent` on `(owner_id, parent_id, trashed_at)`
- `idx_folders_starred` on `(owner_id, starred)`
- `idx_activity_created` on `(user_id, created_at)`
- `idx_sessions_user` on `(user_id, revoked_at)`
- `idx_folders_system` on `(owner_id, system_key)`
- `idx_files_locked` on `(owner_id, locked, trashed_at)`

### 9.9 Migration behavior

`db.js` creates tables and indexes with `IF NOT EXISTS`, then checks for missing legacy columns and adds them with `ALTER TABLE`. This preserves existing data across upgrades. Newer columns include avatar URL, folder star/trash fields, file kind/starred/locked/access/trash fields, and user preference fields. Foreign keys are enabled before schema creation.

## 10. Authentication and security

### 10.1 Sign-in and session lifecycle

1. `POST /api/auth/login` validates username/password.
2. Unknown users still run a bcrypt comparison against a dummy hash, then the server waits 250 ms before returning a generic error.
3. Successful login inserts a `sessions` row and signs a JWT containing `sub` (user ID) and `sid` (session ID).
4. The JWT is written to an HttpOnly cookie. It is never exposed to React state or JavaScript.
5. Every authenticated request verifies both the JWT signature and the active session row.
6. Logout revokes the session row and clears the cookie.
7. Password change hashes the new password with cost 12 and revokes all other active sessions.
8. Session revocation from Settings marks `revoked_at`; the next request with that JWT is rejected.

### 10.2 Cookie properties

- `HttpOnly: true`
- `SameSite: Lax`
- `Secure: true` only when the request is seen as HTTPS (for example behind Tailscale Serve)
- `Path: /`
- Max age = `SESSION_DAYS` × 24 × 60 × 60 × 1000

### 10.3 CSRF and cross-origin protection

- Mutating requests (`POST`, `PATCH`, `DELETE`, etc.) that include an `Origin` header are checked.
- The origin host must match `Host` or `X-Forwarded-Host`, and the protocol must match `req.secure`.
- If proxy rewriting prevents that match, `Sec-Fetch-Site: same-origin` is accepted because the browser controls it.
- Missing `Origin` is allowed for non-browser clients; the session cookie still authenticates.
- Blocked attempts are logged and return HTTP 403 `origin_blocked`.
- Cookies are SameSite=Lax, which further limits cross-site cookie sending.

### 10.4 Password and PIN storage

- User passwords: bcrypt cost 12.
- Locker PIN: bcrypt cost 10, 4–12 digits.
- PINs are never stored in plaintext. The initial PIN is 1234 and `lockerPinChanged = 0` until changed.
- There is no password-reset email flow. Recovery requires database/account administration on the host.

### 10.5 Locker access control

- Unlocking requires a valid PIN and an authenticated session.
- The server returns an HMAC-SHA256 signed token with `sub` (user ID) and `exp` (30 minutes).
- Token signatures use `JWT_SECRET`; comparison is timing-safe.
- Locker APIs require `X-Locker-Token`, `?locker=`, or `lockerToken` in the body.
- Preview/download of a locked file requires the locker token in addition to the session.
- The frontend stores the token in `sessionStorage` and clears it immediately when leaving `/locker` or on locker errors.
- Locker files are excluded from browse, dashboard statistics, trash lists, and file search.
- Locker files are permanently deleted, not moved to Trash.

### 10.6 Encryption at rest

- Only Locker files are encrypted by the application.
- Normal `My Files` content is stored as ordinary files and relies on OS filesystem permissions and disk encryption for at-rest protection.
- `cloud.db` stores metadata and password/PIN hashes but is not encrypted by the application.
- The 32-byte `.locker-key` is stored beside the database. A backup of the vault without this key cannot be decrypted.
- AES-256-GCM provides confidentiality and integrity; a modified ciphertext fails authentication.

### 10.7 Upload and filesystem protections

- Multer writes uploads to `<STORAGE_ROOT>\.uploads` with random part names.
- Per-file size limit and maximum 25 files per request.
- Free-space check reserves an additional 64 MB.
- Filenames are sanitized for Windows invalid characters, control characters, reserved names, trailing dots/spaces, extension format, and length.
- `uniqueName` prevents duplicate display names within a folder and handles collisions with ` (n)`.
- `resolveStoragePath` rejects traversal outside the storage root.
- HTML/SVG previews are served with restrictive content types/CSP; downloads force attachment where appropriate.
- File content is served with `X-Content-Type-Options: nosniff`, `Accept-Ranges: bytes`, and private caching.
- Previews do not execute active HTML as a page; HTML-like files are served as text or attachment.

### 10.8 HTTP security headers

Helmet configures:

- Content Security Policy limited to `'self'`, with inline styles allowed and data/blob images/media.
- `frameAncestors 'self'`
- HSTS for 180 days when HTTPS is used
- Referrer policy `no-referrer`
- Cross-origin resource policy `same-origin`
- `x-powered-by` disabled
- No wildcard CORS

### 10.9 Network boundary

- Backend binds only to `127.0.0.1` by default.
- Remote access should use Tailscale Serve over HTTPS to loopback.
- Tailscale Funnel must remain disabled.
- Router port forwarding and public bind addresses are not supported by the recommended setup.
- Tailscale membership is an additional network boundary, not a replacement for the app login.
- `docs\TAILSCALE_SETUP.md` contains host-specific verification data. Treat that file as environment-sensitive when sharing the project.

### 10.10 Security limitations

- No multi-factor authentication.
- No account lockout beyond the 10-per-15-minute rate limit.
- No automatic session cleanup; expired/revoked rows remain until manually purged.
- No antivirus or malware scanning.
- No audit log tamper protection; an operator with database access can modify logs.
- A host administrator can read normal library files and the Locker key. Locker encryption protects against casual browsing and copied vault files, not a fully compromised host.
- `.env`, database backups, and `.locker-key` must be protected as sensitive material.

## 11. API reference

### 11.1 Conventions

- Base path: `/api`
- Authentication: HttpOnly session cookie except `/api/health` and login/logout.
- JSON request bodies unless noted as multipart or stream.
- Successful JSON responses use domain-specific objects plus an optional `message`.
- Errors: `{ "error": { "message": "Human-readable text", "code": "machine_code" } }`.
- Item access always includes owner scoping; another user's item behaves as not found.
- Timestamps are ISO-8601 strings.
- Locker endpoints additionally require `X-Locker-Token`, `?locker=` or a body `lockerToken`.

### 11.2 Health

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | No | Reports status, app name, version, storage writability, and server time. |

### 11.3 Authentication

| Method | Path | Auth | Body / query | Description |
| --- | --- | --- | --- | --- |
| `POST` | `/api/auth/login` | No | `{ username, password }` | Rate-limited login; sets session cookie; returns user and settings. |
| `POST` | `/api/auth/logout` | No | — | Revokes the current session if present; clears cookie; returns `{ ok, hadSession }`. |
| `GET` | `/api/auth/me` | Yes | — | Returns current user, settings, and `sessionId`. |
| `PATCH` | `/api/auth/profile` | Yes | `{ displayName?, email?, avatarUrl? }` | Updates display name, optional email, and avatar data URL. |
| `POST` | `/api/auth/password` | Yes | `{ currentPassword, newPassword }` | Changes password and revokes other sessions. |
| `GET` | `/api/auth/sessions` | Yes | — | Lists active sessions with current-session marker. |
| `POST` | `/api/auth/sessions/revoke-others` | Yes | — | Revokes every active session except the current one. |
| `DELETE` | `/api/auth/sessions/:id` | Yes | — | Revokes one owned session; reports whether it was the current session. |

### 11.4 Browsing and search

| Method | Path | Auth | Query parameters | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/browse` | Yes | `q`, `kind`, `starred`, `recent`, `folder_id`, `sort`, `order`, `page`, `limit` | Lists folders/files for the current location or a flat search/filter view. |

Query details:

- `q`: filename/folder-name search, maximum 120 characters, escaped `%`/`_`.
- `kind`: one of `image`, `video`, `audio`, `document`, `archive`, `other`.
- `starred=1`: only starred items.
- `recent=1`: flat view ordered by `accessed_at` then `updated_at`.
- `folder_id`: browse a specific folder; omitted means root.
- `sort`: `name`, `modified`, `size`, or `kind`.
- `order`: `asc` or `desc`.
- `page`: 1–100,000, default 1.
- `limit`: 1–200, default 40 (UI uses 200).
- `flat` mode is triggered by search, kind, starred, or recent.

Response includes `mode`, `folder`, `breadcrumb`, `folders`, `files`, `pagination`, and normalized `query`. Locker items are always excluded.

### 11.5 Upload

| Method | Path | Auth | Content | Description |
| --- | --- | --- | --- | --- |
| `POST` | `/api/upload` | Yes | `multipart/form-data` with `files`, optional `folder_id`, optional `locker_token` | Uploads one or more files, auto-files root uploads, enforces limits, returns created file rows. |

Behavior:

- Maximum 25 files per request.
- Per-file size limited by `config.maxUploadBytes`.
- No files → `no_files`.
- Unknown destination folder → `folder_missing`.
- Locker destination requires a valid locker token.
- Root uploads use automatic folders; explicit folder uploads stay in that folder.
- Missing storage root → HTTP 503 `storage_unavailable`.
- Insufficient disk space → `insufficient_storage`.
- Returns HTTP 201 with `files`, `folderId`, `autoFiled`, and `message`.

### 11.6 Files

| Method | Path | Auth | Body / query | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/files/:id` | Yes | — | Returns one visible file. |
| `PATCH` | `/api/files/:id` | Yes | `{ name?, starred?, folder_id? }` | Rename, star/unstar, or move a file. |
| `DELETE` | `/api/files/:id` | Yes | — | Moves a file to Trash. |
| `POST` | `/api/files/:id/restore` | Yes | — | Restores a file from Trash. |
| `DELETE` | `/api/files/:id/permanent` | Yes | — | Permanently deletes a trashed file and its content. |
| `POST` | `/api/files/:id/copy` | Yes | — | Duplicates a file in the same folder as `name (copy).ext`. |
| `POST` | `/api/files/bulk` | Yes | `{ action, ids }` | Action is `trash`, `star`, or `unstar`; maximum 500 IDs. |
| `POST` | `/api/files/bulk-download` | Yes | `{ ids }` | Streams a ZIP of up to 500 selected files. |
| `GET` | `/api/files/:id/preview` | Yes | Optional `locker` token for locked files | Serves inline content with Range support. |
| `GET` | `/api/files/:id/download` | Yes | Optional `locker` token for locked files | Serves attachment content with Range support. |

File update rules:

- Trashed files must be restored before editing.
- Rename rejects empty names and applies collision-safe unique naming.
- Move target must be an active owned folder and cannot be the Locker folder; use Locker endpoints instead.
- Moving/renaming mirrors the physical file through `syncFileStorage`.
- Star/unstar changes only metadata.
- Copy rejects trashed files.
- Bulk operations skip missing, trashed, or locked files.
- Bulk ZIP deduplicates names within the archive.
- Locked files require a valid locker token for preview/download.

### 11.7 Folders

| Method | Path | Auth | Body | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/folders/tree` | Yes | — | Lists all active folders with path strings for pickers. |
| `POST` | `/api/folders` | Yes | `{ name, parent_id? }` | Creates a folder under root or an active parent. |
| `PATCH` | `/api/folders/:id` | Yes | `{ name?, starred?, parent_id? }` | Rename, star/unstar, or move a folder. |
| `DELETE` | `/api/folders/:id` | Yes | — | Moves a folder and its contents to Trash. |
| `POST` | `/api/folders/bulk` | Yes | `{ action, ids }` | Action is `trash`, `star`, or `unstar`; maximum 500 IDs. |

Folder rules:

- Folder names are required, limited to 120 characters, sanitized, and made unique among siblings.
- A folder cannot be moved inside itself or a descendant.
- The Locker system folder cannot be used as a create, move, or bulk target.
- Creating/renaming/moving mirrors the physical directory and re-homes contained files where needed.
- Trashing a folder keeps `trashed_with` NULL on the folder the user deleted (that is what lists it in Trash) and marks every descendant folder and contained file with `trashed_with` equal to that root folder ID.
- Restoring a folder clears the inherited trash state for the subtree.

### 11.8 Trash

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/trash` | Yes | Lists trashed roots and loose trashed files with original location, deletion time, size, and folder item counts. |
| `POST` | `/api/trash/restore/:type/:id` | Yes | Restores `file` or `folder`. |
| `DELETE` | `/api/trash/:type/:id` | Yes | Permanently deletes `file` or `folder`. |
| `POST` | `/api/trash/empty` | Yes | Permanently deletes every trashed item for the user. |

Permanent deletion rules:

- A file must already be trashed before permanent deletion.
- A folder must already be trashed before permanent deletion.
- Deleting a folder permanently removes all contained files and subfolders.
- Emptying trash removes content files and metadata and returns counts.
- Locker files are not included in Trash.

### 11.9 System and administration

| Method | Path | Auth | Body / query | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/system/stats` | Yes | — | Dashboard counts, storage, auto-folder IDs, library rows, recent files, photos. |
| `GET` | `/api/system/storage` | Yes | — | Used bytes, file count, disk capacity, and upload limit. |
| `GET` | `/api/system/settings` | Yes | — | User appearance settings. |
| `PATCH` | `/api/system/settings` | Yes | `{ compact?, defaultView? }` | Updates user appearance settings. |
| `GET` | `/api/system/activity` | Yes | `limit` (1–100, default 20) | Recent activity entries. |
| `GET` | `/api/system/downloads` | Yes | `limit` (1–100, default 40) | Recent download activity with current file availability. |
| `GET` | `/api/system/import` | Yes | — | Drop-folder info, limits, storage location info. |
| `POST` | `/api/system/import` | Yes | `{ mode?: 'library' }` or empty | Imports drop folder and indexes library; `library` mode only indexes. |
| `GET` | `/api/system/app-info` | Yes | — | Runtime versions, uptime, storage, database, limits, environment. |
| `GET` | `/api/system/directories` | Admin | `path` | Lists subdirectories and drive roots for the folder picker. |
| `POST` | `/api/system/directories` | Admin | `{ parent, name }` | Creates a directory from the folder picker. |
| `GET` | `/api/system/storage-root` | Admin | — | Current/configured storage paths and writability. |
| `POST` | `/api/system/storage-root` | Admin | `{ storageRoot, importDir?, migrate? }` | Changes/migrates storage location. |
| `PATCH` | `/api/system/admin-settings` | Admin | `{ maxUploadMb?, sessionDays? }` | Updates installation limits and persists them. |

Admin-only endpoints return HTTP 403 `admin_only` for non-admin roles. The directory picker skips hidden directories and protected system directories such as `$Recycle.Bin`, `System Volume Information`, `Recovery`, `Config.Msi`, and `Windows.old`.

### 11.10 Locker

| Method | Path | Auth | Body / query | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/locker` | Yes | — | Returns locker folder ID/name, count, size, PIN status. |
| `POST` | `/api/locker/unlock` | Yes | `{ pin }` | Verifies PIN and returns a 30-minute locker token. |
| `GET` | `/api/locker/files` | Yes + locker token | Header `X-Locker-Token` or `?locker=` | Lists protected files. |
| `POST` | `/api/locker/files` | Yes + locker token | `{ ids }` | Encrypts and moves up to 500 files into the Locker. |
| `POST` | `/api/locker/:id/restore` | Yes + locker token | `{ folderId?, lockerToken? }` | Decrypts and moves a protected file to the matching library folder (Photos, Videos, Documents, Audio) or My Files. |
| `PATCH` | `/api/locker/:id/rename` | Yes + locker token | `{ name, lockerToken? }` | Renames a protected file (also repairs kind/MIME from the new extension). |
| `POST` | `/api/locker/rescan` | Yes + locker token | `{ lockerToken? }` | Re-indexes orphan vault files, restores lost names/types, and repairs guessed entries. |
| `DELETE` | `/api/locker/:id` | Yes + locker token | Header or body token | Permanently deletes a protected file. |
| `PATCH` | `/api/locker/pin` | Admin | `{ currentPin, newPin }` | Changes the Locker PIN. |

Locker responses deliberately use `notFound` for inaccessible files where appropriate, and HTTP 403 `locker_locked` when the token is missing/expired.

### 11.11 Notepad

| Method | Path | Auth | Body / query | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/notes` | Yes | `?q=` optional | Lists notes (pinned first, newest first); `q` searches title and body. |
| `POST` | `/api/notes` | Yes | `{ title?, body?, color?, pinned? }` | Creates a note. An empty title is derived from the first body line. |
| `PATCH` | `/api/notes/:id` | Yes | `{ title?, body?, color?, pinned? }` | Saves changes (used by the editor's auto-save). |
| `POST` | `/api/notes/:id/duplicate` | Yes | — | Copies a note with a “(copy)” title. |
| `DELETE` | `/api/notes/:id` | Yes | — | Deletes a note permanently. |

Notes are stored as Markdown (maximum 200,000 characters of body text) in the `notes` table and are always scoped to the signed-in user.

### 11.12 Static application routes

- `GET /assets/*` serves hashed build assets with immutable long-term caching when `web\dist\assets` exists.
- `GET *` serves `web\dist\index.html` for client-side routes, except paths beginning `/api/`.
- If `web\dist\index.html` is missing, non-API routes return HTTP 503 with instructions to run `npm run build` or `npm run dev`.
- API fallback for an unknown endpoint returns HTTP 404 `not_found`.

## 12. Frontend routes and interface

### 12.1 Route table

| Route | Page component | Purpose |
| --- | --- | --- |
| `/login` | `Login` | Sign-in screen; redirects authenticated users onward. |
| `/` | `Dashboard` | Greeting, library summary, photo gallery, quick actions. |
| `/files` | `Files` → `FileBrowser` | Browse cloud root. |
| `/folder/:id` | `Folder` → `FileBrowser` | Browse a specific folder. |
| `/photos` | `AutoFolder type="photos"` | All image-kind files. |
| `/videos` | `AutoFolder type="videos"` | All video-kind files. |
| `/documents` | `AutoFolder type="documents"` | All document-kind files. |
| `/audio` | `AutoFolder type="audio"` | All audio-kind files. |
| `/search?q=...` | `Search` → `FileBrowser` | Filename/folder-name search. |
| `/recent` | `Recent` → `FileBrowser` | Recently accessed/updated files. |
| `/starred` | `Starred` → `FileBrowser` | Starred items. |
| `/favorites` | `Starred` → `FileBrowser` | Alias for starred items. |
| `/trash` | `Trash` | Restore or permanently delete trashed items. |
| `/locker` | `Locker` | PIN-protected encrypted files. |
| `/notepad` | `Notepad` | Auto-saving Markdown notes with live preview; also linked from Quick Actions. |
| `/settings` | `Settings` | Profile, security, appearance, admin, sessions, about. |
| `*` | Redirect | Unknown routes redirect to `/`. |

Protected routes render a boot screen while the session check runs, then redirect to `/login` with the intended path in router state if no user is authenticated.

### 12.2 Layout shell

- `AppShell` composes the ambient background, sidebar, top bar, main scroll area, page transition, and footer.
- Sidebar navigation groups: Workspace (Dashboard, All Files, Recent, Favorites), Library (Photos, Videos, Documents, Audio), System (Locker, Trash, Settings).
- The Trash nav item shows a badge with trashed file + folder count.
- Sidebar storage card shows used/total local disk, percentage, file count, and a link to Settings.
- Sidebar user card shows avatar, display name, username, and sign-out.
- Desktop sidebar starts collapsed as an icon rail at widths ≥1021 px unless a preference is stored; mobile opens a drawer.
- The top bar provides the mobile menu button, search, and account controls.
- The app footer repeats the product name and privacy statement.
- Route changes close the mobile drawer, reset window and content scroll, and animate the new page.

### 12.3 Component map

| Component | Responsibility |
| --- | --- |
| `AppShell` | Global layout, sidebar state, idle logout, scroll reset. |
| `Sidebar` | Primary navigation, stats, storage meter, account/logout. |
| `TopBar` | Mobile menu, search, account menu. |
| `FileBrowser` | Main file/folder list, selection, actions, drag-drop, dialogs. |
| `FileGrid` | Grid/list presentation of folder and file cards. |
| `FileKindIcon` / `FileThumb` | Kind-specific icons and image thumbnails. |
| `PreviewModal` / `PreviewBody` | Image/video/audio/PDF/text/CSV preview and metadata. |
| `UploadProvider` / `UploadModal` | Upload queue, progress, cancel, retry, completion. |
| `MoveDialog` | Folder destination picker for moves. |
| `FolderPickerDialog` | Server directory browser for admin storage paths. |
| `Modal` | Base modal, confirm dialog, prompt dialog. |
| `Menu` | Accessible popover menu. |
| `Avatar` | Image or initials avatar with optional online dot. |
| `Typewriter` | Greeting animation with reduced-layout-shift behavior. |
| `LogoReveal` | Animated logo treatment. |
| `AnimatedNumber` / `AnimatedBytes` | Count-up numeric and byte transitions. |
| `StorageBar` | Used/total disk bar. |
| `ToastContext` | Success/error/info notifications. |
| `RefreshContext` | Cross-page refresh signal and change notification. |
| `LockerContext` | Locker token, PIN modal, unlock/lock, status. |
| `AuthContext` | Session bootstrap, login/logout, user/settings state. |

### 12.4 State and refresh model

- `AuthProvider` loads `/api/auth/me` at boot and listens for a global `mpc:unauthorized` event emitted by the API client on HTTP 401.
- `RefreshProvider` exposes a version counter. Mutations call `notifyChanged()`; lists and dashboard stats re-fetch on version change.
- `LockerProvider` keeps locker status and token. It loads status when a user is present and clears the token when the route leaves `/locker`.
- `ToastProvider` renders transient notifications.
- `UploadProvider` owns the sequential queue and its modal.
- Browser preferences are stored outside React state in `localStorage`; locker token uses `sessionStorage`.

### 12.5 Preview support

- Images: JPG/JPEG, PNG, GIF, WebP, SVG, BMP, AVIF.
- Video: MP4, WebM, OGV, M4V (browser codec support still applies).
- Audio: MP3, WAV, OGG/OGA, M4A, AAC, FLAC.
- PDF: embedded preview.
- Text: TXT, MD, JSON, XML, YML/YAML, LOG, JS, TS, CSS, HTML/HTM, INI, ENV, SQL.
- Tables: CSV and TSV rendered as a table.
- Other kinds show a file icon and metadata; download remains available.
- HTTP Range requests support seeking in audio/video and large files.

### 12.6 Accessibility and usability

- Semantic buttons, labels, navigation landmarks, and heading structure.
- Focus-visible outlines and keyboard-operable menus/dialogs.
- `aria-expanded` for collapsible Settings sections and sidebar toggle.
- Tabs use `role="tab"` and `aria-selected`; option cards use radio roles.
- Escape closes the sidebar drawer; modal components handle Escape/backdrop behavior.
- Reduced-motion media query disables non-essential motion.
- Touch-friendly controls on small screens.
- Plain-language error messages and toast confirmations.

## 13. Core workflows

### 13.1 Sign in and session restore

1. User submits username and password.
2. The API compares the password hash, creates a session row, signs a JWT, and sets the cookie.
3. The SPA stores only public user/settings state, never the JWT.
4. On reload, `/api/auth/me` restores the session; invalid/revoked sessions redirect to login.
5. Any API 401 dispatches `mpc:unauthorized`, which clears local auth state immediately.

### 13.2 Upload queue

1. The user chooses files, drags them into a browse view, or opens Upload from a folder/dashboard.
2. `UploadProvider` creates a queue item per file and opens the upload modal.
3. Files are uploaded sequentially, one XHR per file, with progress.
4. Cancel aborts the active request and marks pending/uploading items cancelled.
5. Retry re-runs failed/cancelled items.
6. Each success refreshes dashboard/sidebar lists through `notifyChanged()`.
7. Root uploads are auto-filed by kind; explicit folder uploads stay in the folder.

### 13.3 Rename, move, copy, star, and trash

- Rename updates metadata and mirrors the physical name.
- Move updates `folder_id`/`parent_id`, checks destination validity, prevents moving a folder into its own subtree, and mirrors the physical location.
- Copy duplicates the stored file and inserts a new row with a collision-safe name.
- Star/unstar is metadata-only.
- Trash marks the item or folder subtree, preserving original location fields for restore.
- Restore recomputes a unique name if needed and returns the item to the original location when it still exists.

### 13.4 Bulk actions

- Selection supports additive Ctrl/Cmd/Shift behavior and Select all.
- File bulk actions support trash, star, and unstar; folder bulk actions support the same.
- Bulk ZIP is limited to selected files (folders are not recursively zipped by this action).
- The server loops through owned visible IDs, skips missing/trashed/locked items, and reports how many were updated.
- Bulk delete from the browser sends file IDs and folder IDs separately to their respective endpoints.
- Locker bulk actions operate on the selected protected files and use the locker token.

### 13.5 Locker unlock and auto-lock

1. A user navigates to `/locker` or invokes a locker action.
2. `ensureUnlocked()` opens the PIN modal if there is no valid token.
3. `POST /api/locker/unlock` verifies the PIN and returns a token + expiry.
4. The token is stored in `sessionStorage` and attached to locker requests.
5. If a request returns `locker_locked`, the provider clears the token and refreshes status.
6. Leaving `/locker` clears the token; the next visit requires the PIN again.
7. Uploads into the Locker pass the locker token with the multipart request.

### 13.6 Update DB import

1. User pastes files into `IMPORT_DIR` or copies files directly into `My Files`.
2. User presses Update DB on the dashboard or in Settings.
3. The server imports drop-folder files (move + index) and then indexes library files (adopt in place).
4. The response reports imported, indexed, scanned, auto-filed, failed, and skipped counts.
5. An import with no work returns a friendly “No files to save changes.” message.
6. Running the operation again is safe and idempotent.

### 13.7 Storage location change

1. Admin chooses a new absolute storage folder using the picker or typed path.
2. Server validates path/writability and creates `My Files`, `blobs\locker`, and the drop folder.
3. Unless migration is disabled, existing library and Locker content move to the new root.
4. The selected paths persist in `app_settings`.
5. The database stays at its original path; Settings shows that path explicitly.
6. Clients refresh after the change.

### 13.8 Password and session security workflow

- Password change requires current password, at least 8 characters, and a different new password.
- On success, all other sessions are revoked immediately.
- Users can revoke individual sessions or all other sessions from Settings.
- Idle logout after five minutes revokes the current session server-side and navigates to login with an explanatory toast.

## 14. Administration and maintenance

### 14.1 Administrator responsibilities

- Keep the `.env` file, database backups, and `.locker-key` private.
- Change the seeded administrator password immediately after first login.
- Change the default Locker PIN from 1234.
- Choose a storage drive with sufficient free space and reliable backups.
- Verify `/api/health` after service restarts.
- Review Tailscale Serve status and keep Funnel disabled.
- Periodically test restore procedures on a non-production copy.

### 14.2 Admin-only actions

- Change storage root and drop folder.
- Change maximum upload size and session length.
- Change the Locker PIN.
- Browse server directories with the storage picker and create directories there.

All other authenticated users can manage their own files, folders, profile, password, sessions, appearance, and Locker contents subject to the same owner-scoped rules.

### 14.3 Routine maintenance checklist

- Confirm disk free space is healthy.
- Confirm the storage drive is online and writable.
- Check `data\logs\origin-blocked.log` for unexpected cross-origin attempts.
- Review active sessions for unknown devices.
- Verify backups include `My Files`, `blobs\locker`, `data\cloud.db`, `.jwt-secret`, and `.locker-key`.
- Rebuild `dist` after frontend changes.
- Re-run packaging after dependency or Electron changes.
- Remove abandoned `.uploads` fragments if they accumulate; startup already clears fragments older than six hours.

### 14.4 Logs and diagnostics

- `GET /api/health` provides the quickest backend/storage status.
- `GET /api/system/app-info` provides paths, versions, uptime, database size, and limits.
- `data\logs\origin-blocked.log` records blocked same-origin failures with method, path, origin, host, forwarded host/proto, secure flag, Sec-Fetch-Site, user agent, and timestamp.
- `scripts\start-cloud.ps1` writes daily server stdout/stderr logs to `data\logs\server-yyyyMMdd.log` and `.err.log`.
- Electron logs backend output to its console with a `[backend]` prefix.

### 14.5 Data retention behavior

- Trash is retained indefinitely until restored or permanently deleted.
- Activity logs are retained indefinitely; there is no automatic purge UI.
- Revoked/expired sessions remain in the table; `requireAuth` rejects them but does not delete them.
- Upload fragments older than six hours are deleted at startup.
- Locker preview cache is deleted at startup and after restore/delete.
- There is no file version history; uploading a same-named file creates a collision-safe new name rather than replacing the old file.

## 15. Desktop application

### 15.1 Electron architecture

- Main process: `electron/main.js`
- Preload bridge: `electron/preload.js`
- Setup wizard: `electron/setup.html`
- Renderer: the same production web app loaded from `http://127.0.0.1:3000`
- Backend: a child Node process running `server/index.js` with `ELECTRON_RUN_AS_NODE=1`

### 15.2 Desktop configuration files

| Path | Purpose |
| --- | --- |
| `%APPDATA%\PersonalCloud\desktop.json` | Storage root, data directory, admin username, Tailscale remote URL |
| `%APPDATA%\PersonalCloud\setup.complete` | Marker that the setup wizard finished |
| `%APPDATA%\PersonalCloud\data` | Default desktop-mode data directory |

The desktop mode does **not** persist the admin password in `desktop.json`. The password is passed to the backend only for the initial seeding request.

### 15.3 First-run setup

1. Electron starts the backend with default paths and waits for health.
2. If `setup.complete` is missing, the setup window opens.
3. User selects a storage folder and enters an admin username and password.
4. Password policy: 12+ characters with uppercase, lowercase, and a number.
5. Electron creates the storage/data directories, saves `desktop.json`, restarts the backend with the chosen paths and seed credentials, waits for health, writes `setup.complete`, closes the setup window, and opens the dashboard.
6. If health never becomes available, setup reports an error and does not mark setup complete.

### 15.4 Default desktop storage

- If `D:\` exists, storage defaults to `D:\MyCloudStorage`.
- Otherwise, storage defaults to `<user home>\PersonalCloud`.
- Desktop data defaults to `%APPDATA%\PersonalCloud\data`.
- Overrides are stored in `desktop.json`.

### 15.5 Tray and window behavior

- Closing the main window hides it instead of quitting.
- Tray menu:
  - Open Personal Cloud
  - Open storage folder
  - Restart server
  - Exit
- Double-clicking the tray icon reopens the window.
- `Exit` sets a quitting flag and quits the app; `before-quit` stops the normal hide behavior.
- Single-instance lock focuses the existing window when a second instance launches.
- External links open in the system browser; new Electron windows are denied.
- The main window has context isolation, no Node integration, and sandbox enabled.

### 15.6 Desktop IPC API

The desktop windows use two small context bridges. `electron/preload.js` (an
older `window.personalCloudDesktop` bridge whose `desktop:*` channels were never
registered) has been removed: calling into it only produced "No handler
registered for 'desktop:...'" errors.

The main window loads `electron/status-preload.cjs` (used only by the failure
page shown when the backend cannot start):

`window.personalCloud` exposes:

| Method | Purpose |
| --- | --- |
| `retryBackend()` | Stop the backend through the controller and reopen the window |
| `openLogs()` | Open `%APPDATA%\PersonalCloud\logs` in Explorer |
| `openSetup()` | Open the setup wizard (change storage, re-run setup) |
| `quit()` | Quit the app (stops the backend first) |

The setup wizard loads `electron/setup-preload.cjs`:

`window.personalCloudSetup` exposes:

| Method | Purpose |
| --- | --- |
| `begin()` | Stop the backend and return the current setup state |
| `getState()` | Paths, admin account, startup and Tailscale state, version |
| `pickFolder()` | Native folder picker for the storage root |
| `validateStorage(path)` | Check writability, free space and an existing database |
| `testTailscale()` | Detect Tailscale and Serve state, plus the download URL |
| `openTailscaleDownload()` / `openTailscaleAdmin()` | Open Tailscale pages |
| `finish(payload)` | Create the admin account, save config, start the backend |
| `openApp()` | Open the main window (only after setup is complete) |
| `openLogs()` / `openStorage(path)` | Open the logs or storage folder |
| `close()` / `quit()` | Close the wizard or quit the app |
| `onTailscaleState(callback)` | Subscribe to `setup:tailscale-state` events |

Every handler validates its sender, so a page loaded in another window cannot
drive the wizard. All `setup:*` channels are registered in `registerIpcHandlers()`;
`app:retry-backend`, `app:open-logs`, `app:open-setup` and `app:quit` serve the
failure page.

### 15.7 Tailscale integration

- Looks for `TAILSCALE_EXE`, standard Program Files locations, or `where.exe tailscale.exe`.
- Reads `tailscale version`, `tailscale status --json`, `tailscale serve status`, and Funnel status.
- Treats `BackendState === "Running"` as connected.
- Builds a remote URL from the MagicDNS `Self.DNSName`.
- Reports `serveConfigured` when Serve status references `127.0.0.1:3000` or `localhost:3000`.
- Configures Serve with `--bg --https=443 http://127.0.0.1:3000`.
- Saves the detected remote URL to `desktop.json`.
- `disableServe()` runs `tailscale serve reset`.

## 16. Operations scripts

### 16.1 `scripts\start-cloud.ps1`

Purpose: start a production backend in the background and verify health.

Parameters:

```powershell
-ProjectRoot "D:\The Logic Forge"
-Port 3000
```

Behavior:

- Resolves project root (defaults to parent of the script directory).
- Checks `http://127.0.0.1:<port>/api/health`.
- If Personal Cloud is already running, exits successfully.
- If another app owns the port, throws an error.
- Requires `web\dist\index.html`; tells the user to run `npm run build` if missing.
- Starts `node server/index.js` hidden with stdout/stderr redirected to `data\logs\server-yyyyMMdd.log` and `.err.log`.
- Polls health for up to about 15 seconds.
- On failure, stops the started process and prints the tail of the error log.

### 16.2 `scripts\stop-cloud.ps1`

Purpose: stop only this app's backend listener.

Parameters:

```powershell
-Port 3000
```

Behavior:

- Finds TCP listeners on the port.
- Inspects each owning process command line.
- Stops a process only if its command line matches `server\index.js` or `server/index.js`.
- Warns and leaves unrelated processes untouched.
- Exits 0 if nothing is listening, 1 if no app process was stopped.

### 16.3 `scripts\install-startup-task.ps1`

Purpose: register a Windows scheduled task to start the backend at user logon.

Parameters:

```powershell
-TaskName "Personal Cloud"
-ProjectRoot "D:\The Logic Forge"
-Remove
```

Behavior:

- Creates a logon trigger for the current `USERDOMAIN\USERNAME`.
- Runs hidden PowerShell with `-NoProfile -NonInteractive -ExecutionPolicy Bypass`.
- Working directory is the project root.
- Runs at limited privilege, starts when available, allows battery operation, no execution time limit, retries three times at one-minute intervals.
- `-Remove` unregisters the task.

### 16.4 `scripts\configure-tailscale-serve.ps1`

Purpose: elevated verification/configuration of Tailscale Serve.

Behavior:

- Requires elevated PowerShell.
- Finds `tailscale.exe`.
- Requires Tailscale to be installed, running, and connected.
- Requires a MagicDNS name with a dot.
- Requires the local Personal Cloud health endpoint to respond and identify itself as Personal Cloud.
- Runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>`.
- Reads Serve status and refuses to continue if Funnel is enabled.
- Verifies the remote HTTPS health endpoint.
- Saves the remote URL to `data\tailscale-remote-url.txt`.
- Never enables Funnel.

### 16.5 `scripts\repair-tailscale.ps1`

Purpose: diagnose, and optionally restart, the Tailscale daemon when `tailscale status` fails.

Behavior:

- Without `-Repair` it only reports: `tailscale.exe` path, version, service state, backend state, MagicDNS name, and `TailscaleIPs`. Safe for a standard user.
- Detects the "service running but no LocalAPI pipe" failure (`open \\.\pipe\ProtectedPrefix\Administrators\Tailscale\tailscaled`) and points at the crash loop in `C:\ProgramData\Tailscale\Logs`.
- Always runs child processes (`tailscale.exe`, `sc.exe`) behind a hard timeout, because both can block on a wedged daemon.
- With `-Repair` it requires elevation, stops the service, falls back to ending a wedged `tailscaled.exe`, starts the service, and waits for the local API to answer.
- Verifies `BackendState`, prints `MagicDNS name`/`Tailscale IPs`, and prints `tailscale serve status`.
- Exits `0` when Tailscale answers, `1` when it does not, and throws with the exact next step (reinstall, `tailscale up`, rerun `configure-tailscale-serve.ps1`).
- Never signs in, never changes Serve/Funnel configuration, and never touches `server-state.conf`.

---

## 17. Build and packaging

### 17.1 Available npm scripts

| Script | Command | Purpose |
| --- | --- | --- |
| `dev` | `concurrently -n api,web -c blue,magenta "npm:dev:api" "npm:dev:web"` | Run API and Vite together. |
| `dev:api` | `node --watch server/index.js` | API with automatic restart on change. |
| `dev:web` | `vite` | Frontend dev server on 127.0.0.1:5173. |
| `build` | `vite build` | Production frontend build to `dist`. |
| `start` | `node server/index.js` | Production API + static SPA on port 3000. |
| `preview` | `vite preview` | Preview the Vite build. |
| `desktop` | `npm run build && electron .` | Build and launch desktop mode. |
| `dist` | `npm run build && electron-builder --win nsis` | Build Windows installer. |

### 17.2 Vite build configuration

- React plugin enabled.
- Dev server host `127.0.0.1`, port `5173`.
- `/api` proxy target `http://127.0.0.1:3000`, `changeOrigin: false`.
- Output `dist`, sourcemaps disabled.
- Chunk-size warning limit 900 kB.

### 17.3 Production serving

- Hashed assets under `/assets` are cached immutably for one year.
- Other static files are cached for one hour.
- SPA entry `index.html` is served with `Cache-Control: no-cache`.
- API routes are handled before the SPA fallback.
- Missing build produces HTTP 503 with build instructions.

### 17.4 Packaging checklist

1. Install dependencies with `npm ci` or `npm install`.
2. Run `npm run build` and confirm `web\dist\index.html` exists.
3. Run `npm start` and verify `/api/health` plus a login.
4. Run `npm run desktop` to verify tray/backend behavior.
5. Run `npm run dist` to build the NSIS installer.
6. Confirm the installer is in `release\`.
7. Download and smoke-test the packaged installer on a clean user profile if possible.

### 17.5 Delivering the source ZIP

The delivery archive is generated outside the project tree:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "d:\pc-audit\make-project-zip.ps1"
```

It writes `D:\The Logic Forge.zip` and a result JSON. The archive root is `The Logic Forge\`. Regenerate the Word edition of this document first (`d:\pc-audit\make-project-docx.ps1` writes `docs\Personal Cloud - Project Documentation.docx`), then rebuild the ZIP whenever source or documentation changes and re-verify the archive.

## 18. Verification and test checklist

There is no formal automated test suite in the repository. The following manual/operational checklist reflects the implemented surfaces and is suitable for release verification.

### 18.1 Build and boot

- `npm install` completes without errors.
- `npm run build` completes and creates `web\dist\index.html` and `web\dist\assets`.
- `npm start` starts without unhandled exceptions.
- `/api/health` returns `status: ok` and `storageWritable: true`.
- The SPA loads at `/` and redirects unauthenticated users to `/login`.
- Browser console has no blocking errors.

### 18.2 Authentication

- Correct credentials sign in and land on the dashboard.
- Incorrect credentials show a generic error and do not reveal whether the username exists.
- More than 10 failed attempts in 15 minutes return rate-limit messaging.
- Reload preserves the session.
- Logout revokes the session and returns to login.
- Idle for five minutes while signed in → automatic logout with toast.
- Change password with wrong current password → error; correct current password → success and other sessions revoked.
- Active sessions list shows current device and allows revoking another session.

### 18.3 Dashboard and navigation

- Greeting typewriter runs without layout jumping.
- Sidebar collapse/expand persists after reload.
- Mobile drawer opens/closes; Escape closes it.
- Desktop header remains a single row at 1024, 1100, 1180, 1280, and 1440 px.
- Library sort options change row order.
- Photo Gallery shows recent images or the empty add tile.
- Quick Actions open the correct views/dialogs.
- Trash badge matches trash counts.

### 18.4 File management

- Upload one file at root → auto-filed into the correct kind folder.
- Upload one file inside a custom folder → stays there.
- Drag-and-drop upload works in browse mode and is ignored in search/library views.
- Progress, cancel, retry, and completion states work.
- Create root/nested folder; duplicate names get a suffix.
- Rename file/folder; physical file/folder name changes.
- Move file/folder; physical location changes; folder cannot move into itself.
- Duplicate file creates a copy in the same folder.
- Star/unstar file and folder; Favorites updates.
- Bulk select, bulk star/unstar, bulk trash, and bulk ZIP.
- Search finds files/folders by partial name; `%` and `_` are treated literally.
- Category views show all files of the kind.
- Preview images, video (seek), audio, PDF, text, and CSV.
- Download individual file; HTTP Range works for large media.
- Recent view updates after preview/download.

### 18.5 Trash and restore

- Trash a file; it disappears from browse and appears in Trash.
- Restore returns it to the original folder.
- Trash a folder; all descendants are hidden and listed as one trash root.
- Restore folder returns contents.
- Name collision on restore creates a unique name.
- Permanently delete a file/folder removes content and metadata.
- Empty Trash deletes all trashed content.
- Locker files never appear in Trash.

### 18.6 Update DB

- Paste files into `IMPORT_DIR`; Update DB moves/indexes them and reports counts.
- Copy a file directly into `My Files\Photos`; Update DB indexes it in place.
- Run Update DB again; no duplicates are created.
- Office lock files, dot-files, `desktop.ini`, and `Thumbs.db` are ignored.
- Imported files land in the correct auto-folders.
- A failure leaves/restores the original drop-folder file where possible.

### 18.7 Locker

- Initial PIN 1234 unlocks a fresh installation.
- Wrong PIN shows an error.
- Leaving `/locker` and returning requires the PIN again.
- Lock button clears the token.
- Upload directly into Locker; file is encrypted under `blobs\locker` and absent from `My Files`.
- Move an existing file into Locker; plaintext source is removed.
- Preview/download requires the locker token.
- Move out decrypts to My Files/selected folder.
- Delete permanently removes the vault file and metadata.
- Categories and counts match content.
- Select all/bulk download/bulk move/bulk delete behave correctly.
- Admin can change PIN; default-PIN hint disappears.

### 18.8 Settings and administration

- Profile avatar upload/resize/save/remove works.
- Display name and email save; username remains read-only.
- Appearance grid/list and compact density persist.
- Admin storage folder picker lists drives/directories and can create a folder.
- Apply storage location succeeds; paths persist after restart; files move when migration is enabled.
- Upload limit and session length save and apply without restart.
- About panel reports paths, disk, DB, Node, uptime, and environment.
- Non-admin cannot access admin endpoints.

### 18.9 Desktop and remote access

- First-run setup validates password rules and creates an account.
- Closing the window hides to tray; tray reopens.
- Tray restart backend works.
- Tray Exit quits.
- Single-instance behavior focuses the existing window.
- Tailscale status shows installed/connected/Serve state accurately.
- Configure Serve succeeds and remote health responds.
- Disable Serve resets configuration.
- Remote login works only through the tailnet and still requires app credentials.

### 18.10 Security and packaging

- Direct API calls without session return 401.
- Cross-origin mutating request with a foreign Origin returns 403.
- Accessing another user's item behaves as not found.
- Path traversal attempts are rejected.
- Upload over limit returns a clear 413/`upload_error`.
- ZIP excludes `node_modules`, `data`, `.git`, and all `.env*` files.
- ZIP includes this documentation in Markdown and Word formats.
- Zip extraction succeeds and source files are readable.

## 19. Troubleshooting

### 19.1 Backend unavailable

- Check `http://127.0.0.1:3000/api/health`.
- Confirm the process is running with `Get-NetTCPConnection -LocalPort 3000 -State Listen`.
- Review `data\logs\server-*.err.log` or the terminal output.
- Confirm `HOST` is `127.0.0.1`, not an unavailable interface.
- Confirm Node.js is 22.5 or newer.

### 19.2 Port 3000 conflict

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen
Get-CimInstance Win32_Process -Filter "ProcessId = <PID>"
```

Use `scripts\stop-cloud.ps1`, which only stops a process whose command line matches this app's `server\index.js`. Otherwise stop the conflicting app or change `PORT` and update the proxy/desktop assumptions.

### 19.3 “No administrator exists yet”

The database has no users and `ADMIN_PASSWORD` is empty. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env`, then restart. For desktop setup, complete the setup wizard.

### 19.4 Frontend 503 or missing UI

Run `npm run build` before `npm start` or the startup script. Confirm `web\dist\index.html` exists. In development, use `npm run dev` and open port 5173.

### 19.5 Storage not writable

- Confirm the drive is connected and the folder exists.
- Choose a different absolute path in Settings or `.env`.
- Check Windows permissions and free space.
- Avoid drive roots as storage locations.
- If the storage root moved, confirm saved `app_settings` paths are valid.

### 19.6 Uploads fail

- Check per-file size against Settings/`MAX_UPLOAD_MB`.
- Remember the 25-file per-request limit and 500-ID bulk limit.
- Check free space (64 MB reserve).
- Confirm the destination folder still exists.
- For Locker uploads, confirm the locker token is valid.
- Review the upload modal for per-file errors.

### 19.7 Files missing after copying with Explorer

Press Update DB to index files copied directly into `My Files`. Ensure files are under the correct library path and not in `data`, `blobs`, or `.uploads`, which are protected from import/index.

### 19.8 Update DB imports nothing

- Confirm `IMPORT_DIR` contains files (not only folders).
- Confirm files are not hidden/dot files or ignored names.
- Confirm `IMPORT_DIR` is not inside `DATA_DIR` or `blobs`.
- Confirm the storage drive is online.
- Check the response for failed/skipped counts.

### 19.9 Locker PIN lost

There is no PIN recovery endpoint. An administrator with database access can reset `lockerPinHash` and `lockerPinChanged` in `app_settings`, but this requires care and should be done with the server stopped. Losing `.locker-key` is different: encrypted files cannot be decrypted without it.

### 19.10 Tailscale remote access fails

- Confirm Tailscale is installed, signed in, and `BackendState` is Running.
- Confirm MagicDNS and HTTPS are enabled in the Tailscale admin console.
- Confirm Serve points HTTPS 443 to `http://127.0.0.1:3000`.
- Confirm Funnel is not enabled.
- Confirm local `/api/health` works first.
- Disconnect conflicting VPN software temporarily.
- Do not change the backend bind address to `0.0.0.0`.

### 19.11 Session immediately expires or login loops

- Confirm system clock is accurate.
- Confirm `JWT_SECRET` is stable; replacing `.jwt-secret` invalidates existing sessions.
- Confirm cookies are not blocked; HTTPS remote clients need Secure cookies.
- Confirm the server-side session row exists and is not revoked.

### 19.12 Cross-origin request blocked

- Use the same origin to access the SPA and API.
- Do not add a separate frontend origin without updating security design.
- Review `data\logs\origin-blocked.log` for forwarded host/proto mismatch.
- Ensure Tailscale Serve forwards HTTPS correctly; do not enable wildcard CORS as a workaround.

## 20. Backup, restore, and migration

### 20.1 What to back up

- `<STORAGE_ROOT>\My Files` — all normal library content.
- `<STORAGE_ROOT>\blobs\locker` — encrypted Locker content.
- `<STORAGE_ROOT>\blobs\locker.vault` — optional Locker marker.
- `<DATA_DIR>\cloud.db` and, when live, `cloud.db-wal` / `cloud.db-shm`.
- `<DATA_DIR>\.locker-key` — required to decrypt the vault.
- `<DATA_DIR>\.jwt-secret` — preserves existing sessions when no env secret is used.
- `.env` — preserves server configuration.
- Desktop mode: `%APPDATA%\PersonalCloud\desktop.json` and its data directory if used.
- Pending files in the drop folder, if you want to preserve unimported work.

### 20.2 Recommended backup procedure

1. Stop the backend (`scripts\stop-cloud.ps1` or tray Stop).
2. Copy the storage root and data directory together to a backup location.
3. Include the `.env` file separately in a secure password manager or encrypted archive.
4. Restart the service.
5. Periodically test restoring into a separate folder/database.

SQLite WAL files should be copied with the main database while the server is stopped. If a live copy is unavoidable, use a SQLite-aware backup or copy the database plus WAL/SHM consistently.

### 20.3 Restore procedure

1. Stop Personal Cloud.
2. Preserve the current data/storage as a recovery copy.
3. Restore `cloud.db`, `cloud.db-wal`, `cloud.db-shm` if present, `.locker-key`, `.jwt-secret`, `My Files`, and `blobs\locker` to their matching paths.
4. Restore `.env` or recreate it with the same `JWT_SECRET`.
5. Start the backend.
6. Verify `/api/health`, login, folder browsing, a preview, a Locker file, and an Update DB run.
7. If sessions are unexpectedly invalid, verify the JWT secret used at backup time.

### 20.4 Restore to another computer

1. Install Node.js/Personal Cloud on the new machine.
2. Stop the backend.
3. Copy the database, storage root, keys, and `.env`.
4. Adjust absolute paths in `.env` (and/or saved `app_settings`) for the new drive layout.
5. Start and verify health/login/files.
6. Install/authorize Tailscale separately on the new machine; never copy Tailscale device identity credentials.
7. Configure Tailscale Serve again and verify the actual HTTPS hostname.
8. Remove or rotate the old machine's access if it is no longer trusted.

### 20.5 Partial recovery scenarios

| Scenario | Recovery |
| --- | --- |
| Storage files exist but database is lost | Rebuild a database/account, then use Update DB to index `My Files`; Locker files cannot be reconstructed without metadata/keys. |
| Database exists but library files are missing | Metadata rows remain but preview/download returns 410 `storage_missing`; restore files from backup to the recorded paths. |
| `.locker-key` lost | Encrypted Locker files cannot be decrypted; restore the key or accept loss. |
| `.jwt-secret` lost | Sessions are invalidated; users sign in again. Other data is unaffected. |
| `ADMIN_PASSWORD` forgotten | Use database-level recovery or restore a backup; there is no web reset. |
| Locker PIN forgotten, key intact | Reset `lockerPinHash`/`lockerPinChanged` in `app_settings` while stopped, or restore a DB backup. |

## 21. Known limitations and assumptions

- The project is Windows-focused; some paths and PowerShell scripts assume Windows.
- The data model supports multiple users, but the UI creates only the initial admin and has no user-management screens.
- There is no public registration, invitation, or role editor.
- No multi-factor authentication.
- No full-text content search; only file/folder names.
- No file versioning, recycle retention policy, or automatic trash expiration.
- No collaborative editing or sync client.
- No thumbnail generation pipeline; image previews use the original file.
- Video/audio preview depends on browser codec support.
- Large ZIP creation streams from disk and is capped at 500 selected files.
- Import/index and storage migration are synchronous request operations; very large libraries can take time.
- Storage relocation is capped at 20,000 files per request.
- The database path does not follow storage-root changes.
- Normal library files are not encrypted by the app; only Locker files are encrypted.
- A fully compromised host or administrator account can read normal files and the Locker key.
- Search and UI pagination are optimized for a single-user/small-library workload.
- `docs\TAILSCALE_SETUP.md` may contain machine-specific names and verification results; review before sharing.
- There is no automated test suite; release verification is manual.
- No automatic cleanup of old sessions or activity logs.
- Trash stores metadata markers, not copies; deleting the underlying file outside the app makes restore unable to recover content.

---

## 22. UI/UX update change log

### 22.1 Locker improvements

- Added category tabs (All, Photos, Videos, Documents, Audio, Other) with live counts.
- Added grid/list views, selection, Select all, bulk download, bulk move-out, and bulk permanent delete.
- Added automatic re-lock when leaving `/locker`.
- Added visible lock/unlock animations and a status hero with protected item count and encrypted size.
- Added protected-file preview/download with locker-token URLs.
- Added Locker PIN management in Settings for administrators.

### 22.2 Settings redesign

- Replaced long stacked panels with collapsible dropdown sections.
- Added profile avatar upload, center-crop, resize, preview, save, and remove.
- Added active-session management and sign-out-other-devices action.
- Added About panel with storage/database/runtime information.
- Added storage-location and drop-folder pickers with migration control.
- Added upload-limit and session-length controls.

### 22.3 Shell and dashboard polish

- Added dark layered theme, ambient orbs, glass panels, and colored file-kind accents.
- Added responsive sidebar rail/drawer behavior and persistent collapsed state.
- Added route transitions and scroll reset.
- Fixed the typewriter greeting area so the animated name does not shift surrounding content.
- Added Photo Gallery rows, My Library size bars, and compact Quick Actions.
- Adjusted header layout so identity copy hides between 901–1180 px to preserve a single row.

### 22.4 File and locker reliability

- Locker bulk operations process selected files sequentially and report failures; token expiry clears the locker state.
- File/folder moves and renames keep the physical storage tree synchronized.
- Drop-folder import protects original files by attempting to restore them on failure.
- Bulk file/folder operations skip invalid, trashed, missing, or protected items and report accurate update counts.
- Library indexing adopts Explorer-copied files in place without duplication.

### 22.5 Branding and content

- Product brand shown as “Personal Cloud” with “The Logic Forge” attribution in the shell and login.
- Login page explains private/self-hosted/preview benefits.
- Footer states that files never leave the owner's network (subject to the operator's Tailscale configuration).

### 22.6 Midnight Pro dashboard refresh

- Adopted the Midnight Pro palette: page `#050816`, sidebar `#0B1220`, cards `#0F172A` (hover `#16213B`), 18 px card radius, `1px solid rgba(255,255,255,0.06)` borders, and a soft `0 8px 30px rgba(0,0,0,0.35)` shadow instead of neon glow.
- Collapsed the accent ladder into one gradient, `linear-gradient(90deg,#06B6D4,#3B82F6,#8B5CF6)`, used for the brand mark, active navigation indicator, primary buttons, storage and library progress bars, and the hero user name.
- Replaced solid rainbow icon blocks with glass tiles: the category colour at 14% opacity behind a solid colour glyph (Dashboard blue, All Files violet, Recent cyan, Favorites amber, Photos cyan, Videos violet, Documents green, Audio pink, Locker amber).
- Sidebar active items use a `rgba(59,130,246,0.12)` wash with a 3 px cyan left indicator; inactive items sit at `#94A3B8` with a `rgba(255,255,255,0.04)` hover.
- The hero uses `linear-gradient(120deg,#0F172A,#1E1B4B)` with the grid texture and glow blobs removed; the ambient orbs behind the shell are dimmed to a hint of colour.
- Text ramps locked to `#F8FAFC` / `#CBD5E1` / `#94A3B8` / `#64748B`, with success `#10B981`, warning `#F59E0B` and danger `#F43F5E` for status accents.
- Delivered as styling only: no component, route, handler, API call, prop, or piece of state was renamed or removed.

### 22.7 No-violet palette pass

- Removed the violet/indigo step from every theme. The third gradient leg (`--grad-c`, which also feeds `--violet`, `--accent-violet` and the brand/primary-button/hero-name ramp) is sky `#7DD3FC` in Aurora, Midnight, Royal, Ocean, Forest and Slate, light rose in Rose, and amber in Sunset.
- Midnight's accent moved from indigo `#818CF8` to azure `#5B9DFF` (`--accent`, `--accent-rgb 91,157,255`, `--link #9EC8FF`). The gradient is cyan → azure → sky.
- Royal was a lavender theme end to end; it is now royal blue: accent `#4F7DF5`, page `#0D1733`, shell/sidebar/topbar on a navy ramp, hero on a blue ramp.
- Rose and Sunset dropped their plum/violet surfaces for wine tones (Rose `#24101D`, Sunset `#261117`) and keep their pink/warm accents.
- Literal violet glows were replaced: the second ambient orb (`#A78BFA → #4C1D95` became `#2F8DFF → #0B3A86`), the tinted hero's radial (`rgba(167,139,250…)` → `rgba(56,189,248…)` plus a blue `linear-gradient`), the login panel and brand column radials, the library-hero radial, the active-nav wash and its 3 px indicator, and the primary-button hover ramp (which had `#A78BFA` and a `rgba(139,92,246,…)` shadow hard-coded).
- Glyph inks followed: hero audio tile `#7DD3FC`, hero video tile `#A5F3FC`, Library Videos/Audio row glyphs `#A5F3FC`, quick-action “violet” tone ink `#A5F3FC`, and `.library-hero__icon--video` / `.dash-float--video` / `.forge-row--video` fills on azure.
- Notepad's “Violet” note colour is now “Sky” (`notes-color--sky`, `--note-tone #38BDF8`); the old `--violet` class is still styled sky so notes saved with that value keep a colour.
- Appearance presets updated to match: Aurora/Midnight/Royal swatch dots, hints (“cyan and blue light”, “Berry wine with soft pink”, “Royal blue with gold”, “Warm wine, amber and rose”), Midnight/Royal accent swatches, and the accent preset row (violet replaced by `#F43F5E`). A custom accent now also writes `--grad-c` (accent mixed 45% towards cyan) so a user colour never inherits a violet end stop.
- Verified in a headless browser on Dashboard, Files, Notepad, Settings and Folder with all eight themes: a computed-style HSL sweep of every visible element reports **zero** colours in the 240–305° (indigo/violet) band; the only remaining 305–335° hits are the pink accents of the Sunset/Rose presets and the pink swatches in the Appearance studio.
- Delivered as styling only plus the Appearance preset table and the Notepad colour label: no route, handler, API, prop or piece of state was renamed or removed.

### 22.8 Solid paints and a readable wordmark

- The topbar wordmark was painting “Cloud” as a translucent accent tint (`--link`) under an 18 px accent glow, which washed the letters out at 1 rem. Both `.topbar__identity-title` and its `em` now use one solid ink (`#F6FAFF`), with the gradient-clip and text-shadow removed, so the lockup next to the shield reads as bright as “Personal”.
- Primary buttons are flat fills again: `.btn--primary` (plus the `.dash-hero`, `.auth-card` and `.library-hero__actions` variants) is solid `#2F8DFF` with white text, `#1F7CE8` on hover and `#1A6FD4` on press. The cyan → azure → sky ramp and the `rgba(139,92,246,…)` glow are gone from the resting, hover and active states, so the label never sits on a moving gradient.
- The active nav item is a solid wash — `rgba(var(--accent-rgb), 0.18)` fill, matching border and a flat `var(--accent)` 3 px indicator with a soft accent halo — instead of the three-stop gradient wash it used before.
- The default avatar colour written for a fresh admin account is now `#4F8DFD` (was `#7045FF`) in both `server/db.js` and `server/security-utils.js`, and the existing `users.avatar_color` rows were migrated to the same blue; nothing reads the column for layout, so this is purely a stored colour.
- The Manager's web shell dropped its last violet radial (`rgba(112,69,255,0.14)` → `rgba(56,189,248,0.16)`), matching the desktop splash and the generated icons.
- Re-verified after the change: a headless computed-style sweep of Dashboard, Files, Notepad, Settings and Folder — in all eight themes — still reports **zero** indigo/violet colours, and the Upload button now computes `background-image: none` on a solid `#2F8DFF` disc.
- Styling only: no token, class, route, handler, prop or stored value was renamed.

### 22.9 The tail of the purple band (279–305°)

- The earlier sweeps remapped hue 230–278° only, so the far end of the band regressed silently. Three violet values were still live: `.nav-link__icon--fuchsia` (the Audio rail icon, tone `fuchsia` in `Sidebar.jsx`) and `.library-hero__icon--audio` on `#F0A6FF → #8B2BBF`, and the Audio stat tile on `--tile: 232, 121, 249` with `--tile-ink: #F5D0FE`.
- A fourth pass (`pass4-purple-ink.mjs` in the audit workspace) widens the window to 305° **for bright inks only** (lightness ≥ 34%). The Rose and Sunset presets deliberately keep dark plum *surfaces* in that hue range — `--bg-deep #180A1C`, `--bg #241028`, `--surface #3D2148`, 29 distinct values at 283–303° and lightness 7–29% — so the lightness guard is what lets the band reach 305° without flattening those two presets to navy.
- Six live replacements in `web/src/theme.css`, all lightness-preserving so contrast layering is unchanged: `#F0A6FF → #A6DAFF` (×2), `#8B2BBF → #2B81BF`, `#F5D0FE → #D0EBFE`, `#F0ABFC → #ABDAFC`, and the triplet `232, 121, 249 → 121, 196, 249`. The `--pink` token was then set back to `#F472B6` by hand: it is a semantic name and the pink is the Audio/Starred identity, not a violet remnant.
- Two indigo leftovers sat 1–2° *below* the old cut-off and were fixed the same way: the decorative “document” float card on the dashboard and login hero (`#5D79E8 → #273F9A` plus its `rgba(133,164,255,0.36)` hairline) and the Aurora layer's `--link` (`#A5B4FC → #A5D8FC`). Royal-blue accent roles (`#4F7DF5` at 223°, `#1D4ED8` at 224°) are intentionally untouched — they read blue, and changing them would shift the brand accent rather than remove violet.
- `manager-web/styles.css` and `electron/setup.html` scanned clean on the same pass and are unchanged.
- Comment safety matters here: the stylesheet documents old values (`“violet #A78BFA → #4C1D95”`), so every pass masks `/* … */` ranges. Because a replacement can change a string's length (`249` → `121`), the comment mask is recomputed for each expression instead of reused.
- Static proof runs against the emitted bundle, not the source: `color-band-scan.mjs` reads all three colour shapes (6-digit hex, `rgb()`/`rgba()`, bare `r, g, b` triplets) and reports `317.02 kB` `index-Blt7AdYm.css` as **31 in-band colours across 29 distinct values, every one of them a Rose/Sunset surface at 283–303° and lightness 7–29%**. No bright paint remains between 240° and 305°.
- The probe was widened so this cannot hide again: `CLASS_PROBE` now enumerates every tone modifier the sheet defines — `nav-link__icon` ×10, `library-hero__icon` ×4, `stat-card__icon` ×7, `notes-color` ×7, `quick-action__icon` ×6, `activity-row__icon` ×5, `storage-mix__dot`/`__fill` ×6 each, `file-kind` ×7, plus `theme-chip`, `__dot`, `__swatch`, `__check`, `__name`, `forge-mini` and the ambient orb. That is 55 combos → **303 computed rows per preset, previously 72 with 25 combos and no library or theme-chip coverage**.
- Re-swept live: **all 14 routes** (dashboard, files, photos, videos, documents, audio, search, recent, starred, trash, locker, notepad, settings, folder) report `violet=0`, and all **eight presets** report `violet=0` with `classViolet=0/303`. The deliberate violet self-test chip is still detected on every run, so the zero is a measurement, not a blind spot.
- Remaining 305–335° hits are exactly the approved pink identity: Audio 28 (the pink ink and hairline of `.library-hero__icon--audio`), Settings 3 (the Rose preset's chip swatch and the pink accent swatch), Rose 1002 and Sunset 56 on their own presets.
- Behaviour re-verified headless after the recolour: the phone drawer opens at 390×844 and 360×740 with `overflow: 0`, `translateX(-318px) → 0` and the scrim fading `0 → 1`; the wordmark lockup stays legible; every route computes `background-image: none` with a transparent border while `data-hero="transparent"`; and a Settings theme chip changes `data-theme`, persists through `PATCH /api/system/settings`, and survives a full reload (the audit restores the original Midnight preset afterwards).
- Shipped as `dist/assets/index-Blt7AdYm.css` (317.02 kB) + `index-CrayKGIB.js` (460.76 kB) in 5.14 s, with ESLint clean and the smoke suites green.
- The Prettier half of that claim did not hold when it was written: `prettier --check .` flagged five files that had drifted out of the 120-column layout — `server/lib/appearance.js`, `web/src/lib/appearance.js`, `web/src/lib/images.js`, `web/src/context/AppearanceContext.jsx` and `web/src/components/AppearanceStudio.jsx` (three array literals collapsed onto one line, one `lucide-react` import list expanded, the `mixHex` channel chain broken, and two JSX attribute sets re-wrapped). They were reformatted with `prettier --write`; the edit is whitespace only, proven by the rebuild emitting the identical `index-Blt7AdYm.css` (317.02 kB) and `index-CrayKGIB.js` (460.76 kB) pair, and `npm run format:check` now reports “All matched files use Prettier code style!” for the whole repository.
- The whole gate was then re-run end to end on 4 December 2026: ESLint exit 0, `npm test` green (backend healthy on its smoke port, Trash `failures=0`, controller `failures=0`, client `failures=0`), `format:check` clean, and `color-band-scan.mjs` still reads the emitted bundle as **31 in-band colours across 29 distinct values, every one a Rose/Sunset surface at 283–303° and lightness 7–29%**.
- Styling only: no token, class, route, handler, prop or stored value was renamed.

---

## 23. Appendix A: error and status codes

### 23.1 HTTP status usage

| Status | Meaning in Personal Cloud |
| --- | --- |
| 200 | Successful read/update; no new resource |
| 201 | Resource created (upload, folder, copy, import work) |
| 206 | Partial content for Range requests |
| 400 | Validation error, missing fields, invalid move, bad folder, etc. |
| 401 | Missing/expired/revoked session or invalid login |
| 403 | Authenticated but forbidden: admin-only, locker locked, cross-origin block |
| 404 | Item/endpoint not found or not owned |
| 410 | Metadata exists but stored content is missing |
| 413 | Upload exceeds size limit (mapped to upload error) |
| 416 | Invalid/unsatisfiable Range request |
| 429 | Login rate limit exceeded |
| 500 | Unhandled server error or locker decryption/internal failure |
| 503 | Storage/import unavailable or frontend build missing |

### 23.2 Error codes

| Code | Typical cause |
| --- | --- |
| `origin_blocked` | Mutating request came from a different origin |
| `not_found` | Unknown API endpoint or item not found |
| `missing_credentials` | Login username/password absent |
| `invalid_credentials` | Incorrect username or password |
| `rate_limited` | Too many login attempts |
| `invalid_display_name` | Display name outside 1–60 chars |
| `invalid_email` | Email format rejected |
| `invalid_avatar` | Avatar data URL invalid/too large |
| `no_changes` | Profile patch had nothing to update |
| `missing_passwords` | Password change fields absent |
| `weak_password` | New password under 8 chars |
| `password_reused` | New password equals current |
| `invalid_current_password` | Current password verification failed |
| `session_not_found` | Session to revoke does not exist/owned |
| `folder_missing` | Destination folder missing/inactive |
| `locker_folder` | Attempt to use Locker folder through normal folder/file move |
| `file_trashed` | Edit/copy attempted on trashed file |
| `invalid_name` | Empty file name |
| `already_trashed` | Trash attempted twice |
| `no_items` | Bulk/locker action with no IDs |
| `too_many_items` | More than 500 IDs |
| `invalid_action` | Unsupported bulk action |
| `files_missing` | Bulk ZIP has no available files |
| `invalid_folder_name` | Empty/too-long/invalid folder name |
| `invalid_move` | Folder moved into itself/subfolder |
| `folder_trashed` | Edit attempted on trashed folder |
| `invalid_type` | Unknown trash type |
| `storage_unavailable` | Storage root missing/unavailable |
| `import_dir_unavailable` | Import folder cannot be opened |
| `invalid_import_dir` | Import folder inside database/blob storage |
| `insufficient_storage` | Not enough free space |
| `upload_error` | Multer/upload failure |
| `no_files` | Upload request contained no files |
| `invalid_path` | Storage path escapes root |
| `storage_missing` | Recorded content file missing |
| `locker_locked` | Missing/expired locker token |
| `locker_pin_invalid` | Wrong PIN or invalid new PIN |
| `locker_decrypt_failed` | Vault file cannot be decrypted |
| `admin_only` | Non-admin used an admin endpoint |
| `invalid_storage_path` | Storage path not absolute/drive root |
| `storage_not_writable` | Candidate storage directory not writable |
| `storage_root_required` | Storage change missing root |
| `directory_required` | Directory creation missing parent |
| `invalid_upload_limit` | Upload limit outside 1–20,480 |
| `invalid_session_days` | Session length outside 1–365 |
| `invalid_view` | Default view not grid/list |
| `server_error` | Generic unhandled error |

### 23.3 API error example

```json
{
  "error": {
    "message": "The destination folder no longer exists.",
    "code": "folder_missing"
  }
}
```

---

## 24. Appendix B: supported file kinds and previews

### 24.1 Kind classification

| Kind | Extensions | Auto-folder |
| --- | --- | --- |
| Image | jpg, jpeg, png, gif, webp, svg, bmp, avif, ico | Photos |
| Video | mp4, webm, ogv, m4v, mov, mkv, avi | Videos |
| Audio | mp3, wav, ogg, oga, m4a, aac, flac, opus | Audio |
| Document | pdf, txt, csv, tsv, md, json, xml, yml, yaml, log, doc, docx, xls, xlsx, ppt, pptx, rtf, odt, ods, odp | Documents |
| Archive | zip, rar, 7z, tar, gz, bz2, xz, iso | My Files root |
| Other | Anything else | My Files root |

MIME type can also classify image/video/audio when the extension is unfamiliar. A recognized extension takes precedence through explicit sets.

### 24.2 Inline preview support

| Preview type | Extensions |
| --- | --- |
| Image | jpg, jpeg, png, gif, webp, svg, bmp, avif |
| Video | mp4, webm, ogv, m4v |
| Audio | mp3, wav, ogg, oga, m4a, aac, flac |
| PDF | pdf |
| Text | txt, md, json, xml, yml, yaml, log, js, ts, css, html, htm, ini, env, sql |
| CSV/TSV table | csv, tsv |

Other files can still be downloaded. Browsers may refuse unsupported codecs even when the extension is listed.

### 24.3 Filename sanitization

- Control characters removed.
- Windows-invalid characters `\ / : * ? " < > |` replaced with `_`.
- Whitespace collapsed; leading/trailing whitespace trimmed; trailing dots/spaces removed.
- Empty names become `untitled`.
- Base limited to 150 characters; extension limited to 20 characters and must match `^.[a-z0-9]+$`.
- Reserved Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`) are prefixed with `_`.
- Duplicate names within the same folder receive ` (1)`, ` (2)`, etc.

## 25. Appendix C: command quick reference

### 25.1 Development and production

```powershell
# Install dependencies
npm install

# Run API + Vite development servers
npm run dev

# Build the frontend
npm run build

# Run production API + built SPA
npm start

# Preview the Vite build
npm run preview

# Build and run the Electron desktop shell
npm run desktop

# Build the Windows NSIS installer
npm run dist
```

> `electron .` (and `npm run desktop`) exits immediately when the installed Personal Cloud app is already running: `electron/main.js` takes a single-instance lock and quits on contention. Reload the running window with Ctrl+R to pick up a fresh `web/dist` build instead of starting a second shell.

### 25.2 Health and diagnostics

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
Get-NetTCPConnection -LocalPort 3000 -State Listen
Get-Content -LiteralPath "D:\MyCloudStorage\data\logs\origin-blocked.log" -Tail 50
Get-Content -LiteralPath "D:\The Logic Forge\data\logs\server-$(Get-Date -Format yyyyMMdd).err.log" -Tail 50
```

### 25.3 Background service scripts

```powershell
# Start production backend with health verification
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\The Logic Forge\scripts\start-cloud.ps1"

# Stop only this app's server/index.js listener
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\The Logic Forge\scripts\stop-cloud.ps1"

# Register automatic start at logon
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\The Logic Forge\scripts\install-startup-task.ps1"

# Remove the startup task
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\The Logic Forge\scripts\install-startup-task.ps1" -Remove

# Configure Tailscale Serve (elevated PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\The Logic Forge\scripts\configure-tailscale-serve.ps1"
```

### 25.4 Tailscale commands

```powershell
$ts = 'C:\Program Files\Tailscale\tailscale.exe'
& $ts status --json
& $ts serve --bg --https=443 http://127.0.0.1:3000
& $ts serve status
& $ts funnel status
& $ts serve reset
```

Never run `tailscale funnel` for this application.

### 25.5 Backup example

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$backup = "E:\Backups\PersonalCloud-$stamp"
New-Item -ItemType Directory -Path $backup -Force | Out-Null
Copy-Item -LiteralPath "D:\MyCloudStorage\My Files" -Destination "$backup\My Files" -Recurse
Copy-Item -LiteralPath "D:\MyCloudStorage\blobs" -Destination "$backup\blobs" -Recurse
Copy-Item -LiteralPath "D:\MyCloudStorage\data\cloud.db" -Destination "$backup\cloud.db"
Copy-Item -LiteralPath "D:\MyCloudStorage\data\.locker-key" -Destination "$backup\.locker-key"
Copy-Item -LiteralPath "D:\MyCloudStorage\data\.jwt-secret" -Destination "$backup\.jwt-secret"
```

Stop the backend before copying the database and keys. Store the backup on encrypted media and protect `.locker-key` and `.env` separately.

### 25.6 Documentation maintenance

- This Markdown file is the source of truth for the project document.
- The Word edition, `docs\Personal Cloud - Project Documentation.docx`, is generated from this Markdown by `d:\pc-audit\make-project-docx.ps1` and must be regenerated after every change here so the two editions stay in step.
- Keep the document version/date table current.
- Do not add real secrets, tokens, passwords, private keys, or host-specific Tailscale verification data.
- Rebuild `D:\The Logic Forge.zip` after documentation changes and re-verify exclusions.

### 25.7 Related project documents

| File | Contents |
| --- | --- |
| `docs\README.md` | Quick start and storage/import overview. |
| `docs\INSTALLATION.md` | Installer-oriented installation notes. |
| `docs\DESKTOP_INSTALLATION.md` | Electron desktop notes. |
| `docs\SECURITY.md` | Security summary. |
| `docs\BACKUP_RESTORE.md` | Backup/restore summary. |
| `docs\MIGRATION_GUIDE.md` | Moving to another computer. |
| `docs\TROUBLESHOOTING.md` | Short troubleshooting guide. |
| `docs\TAILSCALE_SETUP.md` | Detailed Tailscale Serve setup and host-specific verification. |

---

**End of document.**

Personal Cloud 1.0.2 · Complete Project Documentation · Prepared for The Logic Forge · 4 December 2026
