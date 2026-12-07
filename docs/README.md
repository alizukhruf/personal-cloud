# Personal Cloud

Personal Cloud is a private, Windows-hosted file cloud built with React, Express, SQLite, and Electron.

The backend listens only on `127.0.0.1:3000`. Tailscale Serve provides optional private HTTPS access to devices in the same tailnet.

## Run from source

```powershell
npm install
npm run build
npm start
npm run desktop
```

Quality gates: `npm run lint`, `npm run format:check` and `npm test` (backend, trash,
controller and controller-client smoke tests on disposable ports and storage roots).

For a Windows installer:

```powershell
npm run dist
```

The installer is written to `release\Personal-Cloud-Setup-1.0.1-x64.exe`. The full pipeline
(`scripts\build-windows.ps1`) also produces the Server Manager installer
(`Personal-Cloud-Server-Manager-Setup-1.0.1-x64.exe`), bundles both into
`Personal-Cloud-Desktop-1.0.1-x64.zip`, verifies the packaged `app.asar`
(`npm run verify:bundle`) and prints every SHA256 hash.

## Documentation map

| Document | Contents |
| --- | --- |
| `..\README.md` | Quick start, install, tray, backup, build |
| `PROJECT_DOCUMENTATION.md` | Complete reference: schema, API, security, limits |
| `INSTALLATION.md`, `DESKTOP_INSTALLATION.md` | Installer and desktop setup |
| `SECURITY.md` | Threat model and hardening notes |
| `BACKUP_RESTORE.md`, `MIGRATION_GUIDE.md` | Moving and restoring a cloud |
| `SERVER_MANAGER.md` | The separate Server Manager app and controller API |
| `TAILSCALE_SETUP.md`, `TROUBLESHOOTING.md` | Remote access and fixes |
| `PERFORMANCE.md` | Why the UI is built the way it is: painting budget and load size |

## Where files live

| What | Default location |
| --- | --- |
| Library files | `D:\MyCloudStorage\My Files\...` (mirrors the folder tree in the app) |
| Metadata database | `D:\MyCloudStorage\data\cloud.db` |
| Manual import drop folder | `D:\MyCloudStorage\db` |

Paste files into the drop folder, then press **Update DB** in the dashboard's
Quick Actions card. The server moves each file into Photos, Videos, Documents,
Audio or My Files (same filing rules as an upload), indexes it in the database
and records an `import` activity entry. Sub-folders inside the drop folder are
flattened; `desktop.ini`, `Thumbs.db`, dot-files and Office lock files
(`~$...`) are ignored. A run imports at most 1000 files.

The same button also **indexes files that were copied straight into the library
folders** with Explorer — for example screenshots dropped into
`D:\MyCloudStorage\My Files\Photos`. Those files are adopted in place (nothing is
moved, renamed or duplicated), so the Photos page, search and dashboard counters
reflect them immediately. Running Update DB twice is safe: the second run finds
nothing new.

### Changing the storage location

Administrators can change the storage location and the drop folder from
**Settings → Admin controls**, without editing `.env` or restarting:

- the chosen folder is created automatically with `My Files`, `db`, `blobs` and
  `.uploads` inside it;
- existing files are moved to the new location unless *Move existing files to
  the new storage location* is cleared;
- the choice is saved in the database and re-applied at every start;
- the metadata database itself stays where it was first opened (its path is
  shown in Settings).

## Sessions

Sessions last up to seven days (`SESSION_DAYS`). The web interface also signs
the user out automatically after five minutes without mouse, keyboard, touch or
scroll activity, revoking the session cookie before returning to the login
screen.
