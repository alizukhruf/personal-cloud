# My Personal Cloud - Server Manager (standalone controller)

The Server Manager keeps My Personal Cloud running without the Electron window. It is a
single dependency-free Node process that owns two loopback HTTP servers and supervises the
existing backend on port 3000.

```text
127.0.0.1:3101   Web Manager      browser UI (session cookie), optionally served on the
                                  tailnet at /manager by Tailscale Serve
127.0.0.1:3102   Controller API   bearer-token JSON API for the desktop app and scripts
127.0.0.1:3000   Personal Cloud   the unchanged Express backend (data, files, SQLite)
```

Nothing else is exposed: neither port 3101 nor 3102 is ever bound to the LAN, and the
backend keeps binding to `127.0.0.1:3000` exactly as before.

## Two desktop apps, one controller

The repository builds two separate Windows desktop apps. They share the controller but
never share a window, a tray icon or a single-instance lock.

| App | Installer | Window | What it is for |
| --- | --- | --- | --- |
| Personal Cloud | `Personal-Cloud-Setup-<version>-x64.exe` | your library at `127.0.0.1:3000` | the cloud UI, storage setup, the front end |
| Personal Cloud Server Manager | `Personal-Cloud-Server-Manager-Setup-<version>-x64.exe` | the manager page at `127.0.0.1:3101` | backend start/stop/restart, Tailnet card, logs |

- **Server Manager** (`manager-desktop/main.js`) is a thin Electron shell around the Web
  Manager page. It starts or adopts the controller, signs itself in through
  `/api/local-key` (loopback only, so no access key has to be typed), and adds a tray
  menu for the backend. Closing its window leaves it in the notification area;
  **Quit Server Manager** keeps the backend running, while **Stop Server and Quit**
  calls `POST /api/stop` first.
- **Personal Cloud** keeps its own window and tray, and its tray menu now has
  **Open Server Manager**, which launches the installed manager app (or the development
  copy, or the web page as a last resort).
- Both apps read `%APPDATA%\PersonalCloud\controller.json` and write to
  `%APPDATA%\PersonalCloud\logs`, so they always agree on ports and the access key. The
  manager keeps its Chromium profile in `%APPDATA%\PersonalCloudServerManager`, which is
  why both apps can run at the same time.
- The manager installer deliberately ships **no** `server/` folder: it supervises the
  backend the installed Personal Cloud app provides (or the development tree when run
  from source).

```powershell
npm run manager          # run the Server Manager window from source
npm run dist:manager     # build only the manager installer
npm run dist:installer   # icons, smoke test, web build, both NSIS installers
```

## Running it

```powershell
npm run controller        # start the controller (and the backend, if allowed)
npm run controller:dev    # same, restarted by Node watch mode when files change
node controller/index.js  # direct, no npm needed
```

The controller writes a PID file and refuses to start a second copy, so the command is safe
to run from a shortcut, Task Scheduler, or a PowerShell script.

| Environment variable | Effect |
| --- | --- |
| `PERSONAL_CLOUD_NO_AUTOSTART=1` | Never start the backend on launch; only supervise what is already running. |
| `managerPort` | Override 3101 (also settable as `managerPort` in `controller.json`). |
| `controllerPort` | Override 3102 (also settable in `controller.json`). |
| `backendPort` | Override the backend port (default 3000). |
| `PERSONAL_CLOUD_ROOT` | Point at the folder that contains `server/index.js` instead of auto-detecting it. |
| `STORAGE_ROOT` | Fallback storage root when `desktop.json` has none yet. |
| `TAILSCALE_EXE` | Explicit path to `tailscale.exe`. |

Stop it with `Ctrl+C` (or `Stop-Process -Id (Get-Content "$env:APPDATA\PersonalCloud\controller.pid")`).
`SIGINT`, `SIGTERM` and `SIGHUP` all shut down cleanly and remove the PID file.

## How the desktop apps use it

Neither Electron window spawns, restarts or kills the backend itself. Both are thin clients
of the controller API through `electron/controller-client.js`:

1. On start each app probes `GET /healthz`. If nothing answers, it launches
   `controller/index.js` **detached** (`ELECTRON_RUN_AS_NODE=1`, `PERSONAL_CLOUD_ROOT`,
   `STORAGE_ROOT`) so supervision survives closing the window. Concurrent callers share one
   spawn attempt and the controller refuses a second copy.
2. Every start/stop/restart request becomes `POST /api/start`, `/api/stop`, `/api/restart`
   with the bearer key read from `controller.json`. The tray, the status page and the
   `app:status` IPC channel read `GET /api/status` instead of tracking a child process.
3. The API base URL comes from `controllerPort` in `controller.json` (or the
   `controllerPort` environment variable), so a moved controller keeps working without
   rebuilding the app.
4. Crash recovery, backoff and "adopt an already running backend" logic now live only in the
   controller, so the desktop UI mirrors the controller's verdict instead of guessing.

Quitting the front end still stops the backend (`POST /api/stop`), because **Exit Personal
Cloud** means "shut the cloud down". Closing its window only hides it in the tray, and the
separate Server Manager app can start, stop and supervise the backend while the front end is
closed. The controller process itself always keeps running and stays reachable at
`http://127.0.0.1:3101/`.

## Files it touches

Everything lives beside the existing desktop data; the controller never rewrites `desktop.json`.

```text
%APPDATA%\PersonalCloud\controller.json      access key + preferences (owner: controller)
%APPDATA%\PersonalCloud\controller.pid       runtime metadata for helper scripts
%APPDATA%\PersonalCloud\logs\controller.log  controller log (rotated at 2 MB)
%APPDATA%\PersonalCloud\logs\backend.log     backend stdout/stderr (written by the backend)
%APPDATA%\PersonalCloud\logs\manager-desktop.log  Server Manager window log (rotated at 5 MB)
%APPDATA%\PersonalCloud\desktop.json         read only, never written
%APPDATA%\PersonalCloudServerManager\        Server Manager profile (own single-instance lock)
```

The controller never opens, migrates, compacts or deletes the SQLite database, the storage
root, the import folder or `.env`. Start, stop and restart only signal the backend process.

## Backend supervision rules

- **Adopt, never duplicate.** If something already answers on `127.0.0.1:3000/api/health`,
  the controller adopts that process instead of starting a second copy.
- **Foreign port owners are reported, not killed.** If port 3000 is held by a process that is
  not the Personal Cloud backend, the manager shows that in the status card and stop/restart
  refuse to touch it.
- **Crash recovery** restarts the backend with exponential backoff and gives up after a few
  attempts, leaving the reason in the UI and in `controller.log`.
- Graceful stop writes `shutdown\n` to the backend's stdin, then falls back to
  `taskkill /T` and `/T /F` for the process tree.

## Access control

| Surface | Requirements |
| --- | --- |
| Controller API (3102) | Loopback socket **and** loopback `Host` **and** `Authorization: Bearer <key>`. |
| Web Manager (3101) | Loopback socket **and** allowed `Host` (loopback or `*.ts.net`) **and** a session cookie or bearer key. |

The access key is a 64-hex secret generated on first run and stored with mode `0o600` in
`controller.json`. Losing it is harmless: delete the `token` field and the next start
generates a new one.

`GET /api/local-key` on the Web Manager returns the key only to a direct loopback request,
which is how the browser UI signs itself in when you open `http://127.0.0.1:3101/` on the PC
that runs the controller. From any other device the key must be pasted once; the session
cookie lasts 12 hours and is `HttpOnly`, `SameSite=Strict`.

Login attempts and mutations are rate limited per client address. Mutating requests must be
same-origin (no cross-site form posts).

## Tailscale

The tailnet card in the Web Manager drives `tailscale serve`, and only ever adds the
`/manager` path:

```powershell
tailscale serve --bg --https=443 --set-path=/manager http://127.0.0.1:3101
tailscale serve --https=443 --set-path=/manager off
```

Results:

```text
https://<device>.<tailnet>.ts.net/          -> Personal Cloud backend (unchanged)
https://<device>.<tailnet>.ts.net/manager/  -> this Server Manager
```

Funnel is never enabled, the root path is never modified, and turning `/manager` off leaves the
Personal Cloud URL exactly as it was. When the page is served through Tailscale, the manager
strips the `/manager` prefix before routing, so all assets and API calls keep working.

The card reads `tailscale serve status --json` (falling back to the plain text output on older
clients), so it reports the real mount table of Tailscale 1.104 and later:

- `managerServeConfigured` - a `/manager` mount exists.
- `managerServeCorrect` - that mount proxies to `http://127.0.0.1:3101`.
- `managerTarget` - the proxy the mount actually points at.
- `managerUrl` / `cloudRemoteUrl` - `https://<node>.ts.net/manager/` and `https://<node>.ts.net/`.

If `/manager` points somewhere else (for example an old port), the card shows **Wrong target** and
**Expose /manager** re-points the mount without touching `/`.

`https://<node>.ts.net/manager` without the trailing slash is answered with a 302 to
`https://<node>.ts.net/manager/` when the controller sees the path itself. Tailscale Serve strips
the mount prefix before proxying, so for tailnet requests the controller instead serves the manager
page with an explicit `<base href="/manager/">`: the page's relative asset and API URLs then stay
inside the mount instead of resolving against the root mount (the Personal Cloud web app). Without
that, `https://<node>.ts.net/manager` loaded the HTML but its CSS and JS came from the wrong route.
The page CSP allows `base-uri 'self'` for exactly this case.

Never run a bare `tailscale serve off` or `tailscale serve reset`: they drop the `/` mount as well
and take Personal Cloud offline for every device. Remove only the manager route with
`tailscale serve --https=443 --set-path=/manager off`.

If Serve accepts the command but `tailscale serve status` still shows no `/manager` mount, the card
now reports the live Serve output instead of a generic error. Common causes are a Tailscale client
that needs an operator (`tailscale set --operator=%USERNAME%`), HTTPS certificates disabled for the
tailnet, or Funnel policy blocking the mount.

## Troubleshooting

### `https://<node>.ts.net/` returns 503 "The web interface has not been built yet"

The backend is healthy (the manager shows it running and `/api/health` answers) but the installed
Personal Cloud app has no built React client: the controller passes
`<install>\resources\app.asar.unpacked\web\dist` as `DIST_DIR`, and that folder is missing. The API
keeps working, so only page requests fail.

This happens when the installed front-end build predates the `web/` layout (the older installer put
the client in `dist\`). Rebuild and reinstall the front-end app — `npm run dist:installer` or
`npm run dist` — then press **Restart** for the backend in the manager and confirm `GET /` returns
the React shell. Restarting alone never fixes it; the controller runs whatever is installed.

### "This site can't be reached" in the browser while `curl` works

Look for browser extensions that install their own VPN or proxy (Urban VPN and similar helpers).
They take over the browser's DNS/proxy stack, so `*.ts.net` names never reach Tailscale even when
the machine resolves them fine. Disable the extension, clear `chrome://net-internals/#dns`, and
reload — or open the URL in a browser without that extension (Edge's default profile, for example).
Never sign in to the manager while a third-party proxy is active: the access key would travel
through it.

The fallback that ignores browser proxies and MagicDNS entirely is tray -> **Open Server Manager**,
which opens `http://127.0.0.1:3101/` on the host PC.

## Smoke test

```powershell
npm run test:controller
```

`scripts/dev/controller-smoke.mjs` starts a disposable controller (temporary `APPDATA`, temporary
storage root, three free high ports) against the fake backend in
`scripts/dev/controller-smoke-backend`, then asserts health, bearer auth, Web Manager sign-in,
start, idempotent start, restart, crash recovery, settings, the Tailscale status probe and stop.
It never touches port 3000, the real database or the real `%APPDATA%\PersonalCloud` folder, and it
exits non-zero if any check fails. Set `PERSONAL_CLOUD_SMOKE_REPORT` to a file path to keep the
report outside the temporary folder.

```powershell
npm run test:client
```

`scripts/dev/controller-client-smoke.mjs` exercises the module both desktop apps import
(`electron/controller-client.js`): detached controller start, port discovery, the 64-hex key,
shared concurrent starts, `status()`, `start()`, `stop()`, log tails, the missing-key message and
the 401 from a wrong bearer key. It uses its own disposable `APPDATA` and ports and terminates the
controller it started.
