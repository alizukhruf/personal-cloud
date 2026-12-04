# My Personal Cloud - Private Tailscale Remote Access

This guide configures **Tailscale Serve** so Android and other tailnet devices can reach My Personal Cloud over private HTTPS. It does **not** use Tailscale Funnel, public router port forwarding, or a public domain.

## Current verification status

Verified on **2026-11-20** on Windows host **DESKTOP-HNNARIQ**:

| Item | Verified result |
| --- | --- |
| Application | My Personal Cloud, local URL `http://127.0.0.1:3000` |
| Storage | `D:\MyCloudStorage` |
| Database | `D:\MyCloudStorage\data\cloud.db` (SQLite) |
| Backend bind address | `127.0.0.1:3000` only |
| Tailscale | **1.104.7 installed**, service `Running`, `Automatic` |
| Tailscale HTTPS hostname | **`desktop-hnnariq.taild21ac8.ts.net`** |
| Remote URL | **`https://desktop-hnnariq.taild21ac8.ts.net/`** |
| Tailscale Serve | **Configured**: HTTPS 443 -> `http://127.0.0.1:3000` |
| Funnel | **Not enabled**; status shows `(tailnet only)` |
| HTTPS health | **200 OK**, returns `My Personal Cloud` |
| Android device in tailnet | **`alis-s20-fe`** is online in the same tailnet |

The actual verified URL is also stored in:

```text
data\tailscale-remote-url.txt
```

> Do not use `DESKTOP-HNNARIQ` or `127.0.0.1:3000` as the phone URL. Use the **actual MagicDNS name** above.

The setup was completed with ExpressVPN disconnected. If ExpressVPN is re-enabled and Tailscale login or remote access fails, temporarily disconnect ExpressVPN again (two VPN tunnels can conflict), then reconnect Tailscale.

## Architecture and security boundary

```text
Android / other device
  Tailscale app (WireGuard, private tailnet)
        |
        |  HTTPS :443, private tailnet only
        v
Windows: tailscaled + Tailscale Serve
        |
        |  HTTP, loopback only
        v
Express + React production build on 127.0.0.1:3000
        |
        +--> SQLite: D:\MyCloudStorage\data\cloud.db
        +--> Files: D:\MyCloudStorage\My Files\{Photos, Videos, Documents, Audio, ...}
```

- Port **3000 is never exposed to the LAN or public internet**.
- Tailscale Serve terminates HTTPS and connects to the backend over loopback.
- This setup never enables Funnel. After Serve is configured, the URL should be reachable only by devices in the same tailnet (subject to your tailnet ACLs).
- The app still requires its own username/password login. Tailscale access is an additional private network boundary, not a replacement for app authentication.

## 1. Existing application configuration (inspected)

### Backend

`server/index.js`:

- Listens only on `config.host`, which defaults to `127.0.0.1`.
- Uses `app.set('trust proxy', 'loopback')`. Tailscale Serve's `X-Forwarded-Proto: https` and `X-Forwarded-For` headers are trusted only from loopback.
- Uses Helmet with a same-origin Content Security Policy, `frameAncestors 'self'`, HSTS, and no public CORS allowance.
- Rejects cross-origin mutating API requests. The check accepts the public hostname from either `Host` or `X-Forwarded-Host` (ignoring a trailing dot), and requires the origin protocol to match the request protocol. A browser-controlled `Sec-Fetch-Site: same-origin` header is also accepted when a proxy rewrites the host or protocol headers.
- Serves the built React app from `web/dist/`.

`.env` values relevant to remote access:

```text
HOST=127.0.0.1
PORT=3000
DATA_DIR=D:\MyCloudStorage\data
STORAGE_ROOT=D:\MyCloudStorage
```

The JWT secret and administrator password are intentionally **not** repeated in this document. Keep `.env` private; it is git-ignored.

### Authentication and cookies

`server/middleware/auth.js` and `server/routes/auth.js`:

- Authentication uses a signed JWT stored in an **HttpOnly** cookie named by `COOKIE_NAME` (default `mpc_session`).
- `SameSite=Lax`, `Path=/`.
- `Secure` is added whenever Express sees the request as HTTPS. Through Serve, `X-Forwarded-Proto: https` plus the loopback trust setting makes `req.secure` true, so the cookie is `Secure` for remote clients.
- Local HTTP remains usable for development and local login; the local cookie is intentionally not marked `Secure`.
- Sessions are recorded in SQLite and logout revokes the server-side session, not only the browser cookie.
- The JWT is never returned to React or exposed in frontend JavaScript.

### Upload, download, and preview endpoints

- Upload: `POST /api/upload` (authenticated, multipart, per-file size limit from `MAX_UPLOAD_MB`).
- Browse: `GET /api/browse`.
- Metadata: `GET /api/files/:id`.
- Preview: `GET /api/files/:id/preview` (inline).
- Download: `GET /api/files/:id/download` (attachment).
- File and folder routes enforce `requireAuth` and ownership checks.
- Video/audio delivery supports HTTP Range requests, which is needed for seeking in the browser.
- Root uploads are automatically filed into the system folders Photos, Videos, or Documents according to file kind. Uploads explicitly made inside a folder stay in that folder.

### Frontend API URLs

`src/lib/api.js` uses **relative** URLs:

```js
const BASE = '/api';
```

It uses `credentials: 'same-origin'`, and uploads use `XMLHttpRequest` with credentials. There are no hardcoded `localhost:3000` API URLs in the production frontend. During local development only, `web/vite.config.js` proxies `/api` to `127.0.0.1:3000`; the production build is served by Express, so the remote HTTPS origin and API are the same origin.

No CORS configuration is needed or enabled. Do not add wildcard CORS just to make remote access work.

## 2. Install and sign in to Tailscale on Windows

**Completed on 2026-11-20:** Tailscale 1.104.7 is installed and signed in on this laptop, and the Windows service is `Automatic`. The instructions below remain useful for a reinstall or recovery. Installing Tailscale creates its Windows service and network adapter.

1. Install Tailscale using one of these methods:
   - Download the Windows installer from <https://tailscale.com/download/windows> and run it, or
   - In an **elevated PowerShell** window run:

     ```powershell
     winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements
     ```

2. Open Tailscale from the Start menu and sign in with the **same identity/account** used by the Android Tailscale app.
3. Connect Tailscale.
4. In the Tailscale admin console, open **DNS** and confirm:
   - **MagicDNS** is enabled.
   - **HTTPS Certificates** is enabled. Tailscale Serve needs a trusted certificate for the tailnet DNS name.
5. Verify from PowerShell:

   ```powershell
   $ts = 'C:\Program Files\Tailscale\tailscale.exe'
   & $ts version
   & $ts status
   & $ts ip -4
   ```

If the executable is not in that location, use:

```powershell
(Get-Command tailscale.exe).Source
```

If Tailscale is installed but not connected, run:

```powershell
& $ts up
```

Complete the browser sign-in flow it opens. `tailscale status` must show this Windows machine and the Android device in the same tailnet.

### Get the actual HTTPS hostname

Never invent this value. Read it from the installed client:

```powershell
$ts = 'C:\Program Files\Tailscale\tailscale.exe'
$status = & $ts status --json | ConvertFrom-Json
$dnsName = ([string]$status.Self.DNSName).TrimEnd('.')
$remoteUrl = "https://$dnsName/"
$remoteUrl
```

`$dnsName` is the real MagicDNS name, normally shaped like `device-name.tailnet-name.ts.net`. The Windows computer name is not necessarily the same as the Tailscale device name. You can also copy the full DNS name from the **Machines** page in the Tailscale admin console.

The setup script below writes the verified URL to:

```text
data\tailscale-remote-url.txt
```

## 3. Build and start the backend locally

The backend is a standalone Node/Express process. It does not require Electron and does not open a desktop window.

```powershell
Set-Location 'D:\The Logic Forge'
npm run build
npm start
```

For a background start with logs:

```powershell
Set-Location 'D:\The Logic Forge'
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-cloud.ps1
```

The script checks for an existing healthy instance first, starts `node server/index.js` hidden, redirects logs to `data\logs\server-YYYYMMDD.log` and `server-YYYYMMDD.err.log`, and waits for the health endpoint.

Verify that the backend is loopback-only:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health | ConvertTo-Json
Get-NetTCPConnection -LocalPort 3000 -State Listen |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

`LocalAddress` should be `127.0.0.1`, not `0.0.0.0` or `::`. If it is not, fix `HOST` in `.env`, stop the backend, and start it again. Do not change `HOST` to `0.0.0.0` for remote access.

Health should report:

```json
{
  "status": "ok",
  "app": "My Personal Cloud",
  "storageWritable": true
}
```

If `storageWritable` is false, check that `D:\MyCloudStorage` exists and is writable before continuing.

## 4. Configure Tailscale Serve

**Completed and verified on 2026-11-20:**

```text
https://desktop-hnnariq.taild21ac8.ts.net (tailnet only)
|-- / proxy http://127.0.0.1:3000
```

Tailscale Serve configuration on Windows requires an **Administrator PowerShell** window. Open PowerShell with **Run as administrator**, then run:

```powershell
Set-Location 'D:\The Logic Forge'
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\configure-tailscale-serve.ps1
```

The script:

1. Locates `tailscale.exe`.
2. Verifies Tailscale is running and reads `Self.DNSName` from `tailscale status --json`.
3. Verifies the backend is healthy on `127.0.0.1:3000`.
4. Runs the private Serve command for port 443.
5. Checks that Funnel is not configured.
6. Requests `https://<real-host>/api/health` and confirms this app responds.
7. Saves the verified URL to `data\tailscale-remote-url.txt`.

Manual equivalent:

```powershell
$ts = 'C:\Program Files\Tailscale\tailscale.exe'
& $ts serve --bg --https=443 http://127.0.0.1:3000
& $ts serve status
& $ts funnel status
```

On Tailscale versions that reject the explicit `--https=443` form, the default HTTPS port 443 form is also valid:

```powershell
& $ts serve --bg http://127.0.0.1:3000
```

Use only one of these forms; do not use `tailscale funnel`.

A successful `tailscale serve status` should contain an HTTPS URL for the real tailnet hostname and a proxy target of `http://127.0.0.1:3000`. The Funnel status must not contain a public HTTPS mapping.

### Serve lifecycle commands

```powershell
$ts = 'C:\Program Files\Tailscale\tailscale.exe'

# Inspect the current Serve configuration
& $ts serve status

# Stop the HTTPS 443 Serve mapping (keep other Serve config)
& $ts serve --https=443 off

# Clear all Serve configuration on this node (use with care)
& $ts serve reset

# Inspect Funnel; this should not show a public mapping
& $ts funnel status
```

`--bg` is important. Tailscale documents that a Serve command using `--bg` persists across a reboot or a Tailscale restart. Without `--bg`, Serve does not automatically resume. Do not run `tailscale funnel` at any point.

## 5. HTTPS, proxy, cookie, and CSRF behavior

The current backend is already compatible with Serve:

- `trust proxy` is restricted to **loopback**, matching Serve's connection source.
- Serve supplies `X-Forwarded-Proto: https`; Express therefore treats the session as secure and sets the auth cookie with `Secure`.
- `Host` and `X-Forwarded-Host` are both considered by the same-origin CSRF check. This avoids false `origin_blocked` responses when the proxy rewrites the private `Host` header.
- The CSRF check also requires the `Origin` scheme to match the externally visible scheme.
- Browsers send `Sec-Fetch-Site: same-origin` on same-origin mutating requests. That browser-controlled signal is accepted as a fallback if forwarded host/protocol headers are rewritten unexpectedly; cross-site requests remain blocked.
- Rejected mutating requests are recorded in `data\logs\origin-blocked.log` with origin/host/protocol diagnostics (no passwords or cookies).
- Cookies remain `HttpOnly` and `SameSite=Lax`; they are not readable by JavaScript.
- No CORS exception is enabled. The React app and API share the Serve HTTPS origin.
- `JWT_SECRET` remains server-side in `.env`; it is never sent to the frontend.

Do not disable CSRF checks, cookie security, Helmet, or authentication to work around a proxy problem. Diagnose the proxy header or exact URL instead.

### Verify the remote cookie

After opening the real HTTPS URL, sign in and check the browser's developer tools:

- Application/Storage -> Cookies -> `mpc_session`
- `HttpOnly`: checked
- `Secure`: checked for the HTTPS Tailscale site
- `SameSite`: `Lax`

The expected response when the app is reached through Serve is:

```text
Set-Cookie: mpc_session=...; Max-Age=...; Path=/; HttpOnly; Secure; SameSite=Lax
```

If the cookie is missing or not Secure, confirm that the request is using `https://` and that `tailscale serve status` is correct. Do not change the cookie to non-HttpOnly or SameSite=None.

## 6. Frontend compatibility and functional test matrix

The production frontend uses relative `/api` paths, so it works at both:

- Local: `http://127.0.0.1:3000`
- Remote: `https://<real-tailnet-host>/`

Rebuild whenever frontend code changes:

```powershell
npm run build
```

Then restart the backend so it serves the new `web/dist` files.

Run these operations through the Tailscale HTTPS URL, not just locally:

| Operation | Expected result |
| --- | --- |
| Login | Dashboard opens; `mpc_session` is HttpOnly/Secure |
| Dashboard | Stats, recent files, and gallery load |
| File listing | `/api/browse` returns folders/files |
| Upload | File appears in the UI and on `D:` |
| Download | File downloads with the original display name |
| Image preview | Opens in the preview dialog |
| Video preview | Plays; seeking works through Range requests |
| PDF preview | Opens in the preview dialog |
| Folder creation | New folder appears in the current location |
| Rename | File/folder name updates and persists |
| Delete | Item moves to Trash; restore still works |
| Logout | Session revoked; protected API calls return 401 |

For a root upload, confirm it is auto-filed into Photos, Videos, or Documents. For an upload made inside a folder, confirm it stays in that folder.

## 7. Android remote access

The Android phone does **not** need to be on the same Wi-Fi. Tailscale creates a private overlay network over mobile data or any other internet connection.

1. Open **Tailscale** on the Android phone.
2. Sign in to the **same tailnet/account** as the Windows laptop.
3. Toggle Tailscale to **Connected**. Confirm the laptop appears in the peer list and is online.
4. Obtain the Windows laptop's actual HTTPS hostname:
   - Run the hostname command from section 2 on Windows and send/copy the result, or
   - Open the Tailscale admin console -> **Machines** -> the Windows laptop -> copy its full DNS name.
5. Open **Chrome** (or another browser).
6. Enter the complete address, including `https://` and the trailing `/`:

   ```text
   https://desktop-hnnariq.taild21ac8.ts.net/
   ```

   This is the actual verified URL. Do not enter `DESKTOP-HNNARIQ`, `127.0.0.1`, `:3000`, or a public IP address.
7. Sign in with the My Personal Cloud username and password.
8. Test:
   - Open the Dashboard.
   - Upload a photo from Android; it should be stored under `D:\MyCloudStorage\My Files\Photos` and appear in Photos (root uploads are auto-filed).
   - Upload a document and confirm it appears in Documents.
   - Download a file and confirm it appears in Android's Downloads.
   - Preview an image, a video, and a PDF.

If Android cannot load the URL:

- Make sure Tailscale is still connected after the screen has been off.
- Disable Android battery optimization for Tailscale if the connection drops in the background.
- Ensure the laptop is awake, Tailscale is connected, the backend is running, and Serve status is non-empty.
- Use the full MagicDNS name; private DNS or a VPN app can interfere with MagicDNS.
- Confirm the phone and laptop are in the same tailnet and your ACLs allow the phone to reach the laptop.

To prove the URL is private, turn Tailscale off on Android and reload it. It should not be publicly reachable. Turn Tailscale back on to use it.

## 8. Automatic startup and persistence

### Tailscale service

The normal Windows Tailscale installation registers its service for automatic startup. After installation, verify:

```powershell
Get-Service -Name Tailscale |
  Select-Object Name,Status,StartType
Get-CimInstance Win32_Service -Filter "Name='Tailscale'" |
  Select-Object Name,State,StartMode,PathName
```

`StartType`/`StartMode` should be automatic. Tailscale must be connected before Serve can work.

### Backend starts independently of Electron

There is no Electron process in this application. The backend is started by `node server/index.js` (or `npm start`), and the React production build is served by Express. It works independently of any desktop app.

**Completed and tested on 2026-11-20.** The per-user Task Scheduler task is registered for `DESKTOP-HNNARIQ\My-Office` and was tested by stopping the backend and starting it through the task. It is not a Windows service and does not require elevation.

To recreate it, run this from a normal PowerShell window:

```powershell
Set-Location 'D:\The Logic Forge'
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1
```

Verify it:

```powershell
Get-ScheduledTask -TaskName 'My Personal Cloud' |
  Select-Object TaskName,State
Get-ScheduledTaskInfo -TaskName 'My Personal Cloud'

Start-ScheduledTask -TaskName 'My Personal Cloud'
```

Remove it with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1 -Remove
```

The task runs **at sign-in**, not at the Windows boot screen. If the laptop restarts and nobody signs in, the backend will not start until the user signs in. If you need pre-login startup, you must explicitly install a Windows service wrapper (for example NSSM or WinSW) or configure automatic sign-in. Those choices change Windows system behavior, so this project does not install them silently. A service wrapper would also need permission to read `D:\MyCloudStorage` (including `data\cloud.db`) and the project directory.

### Serve persistence

Because Serve was configured with `--bg`, its configuration is stored by tailscaled and resumes after a reboot or Tailscale restart. You do **not** need to rerun `tailscale serve` after every restart. If you ever run `tailscale serve` without `--bg`, rerun the command after a restart.

After a Windows restart, verify:

```powershell
$ts = 'C:\Program Files\Tailscale\tailscale.exe'
Get-Service Tailscale
& $ts status
& $ts serve status
Invoke-RestMethod http://127.0.0.1:3000/api/health | ConvertTo-Json
$dnsName = ([string](& $ts status --json | ConvertFrom-Json).Self.DNSName).TrimEnd('.')
Invoke-RestMethod "https://$dnsName/api/health" | ConvertTo-Json
```

### If the backend is unavailable after restart

1. Check the Tailscale service:

   ```powershell
   Get-Service Tailscale
   & 'C:\Program Files\Tailscale\tailscale.exe' status
   ```

   If it is stopped or disconnected, start the Tailscale app, sign in if prompted, and connect.

2. Check port 3000:

   ```powershell
   Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
     Select-Object LocalAddress,LocalPort,OwningProcess
   ```

   If nothing is listening, start the backend:

   ```powershell
   Set-Location 'D:\The Logic Forge'
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-cloud.ps1
   ```

3. Read the logs:

   ```powershell
   Get-ChildItem 'D:\The Logic Forge\data\logs' |
     Sort-Object LastWriteTime -Descending |
     Select-Object -First 5 Name,Length,LastWriteTime
   Get-Content 'D:\The Logic Forge\data\logs\server-*.err.log' -Tail 50
   ```

4. Confirm Serve:

   ```powershell
   & 'C:\Program Files\Tailscale\tailscale.exe' serve status
   ```

   If the mapping is missing, rerun the elevated Serve command from section 4.

5. Confirm the D drive is mounted and writable. If `D:\MyCloudStorage` is missing, startup and uploads will fail. The health endpoint reports `storageWritable`.

6. If an old process owns the port, inspect it first and then stop only the correct process:

   ```powershell
   Get-NetTCPConnection -LocalPort 3000 -State Listen
   Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" |
     Select-Object ProcessId,Name,CommandLine
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-cloud.ps1
   ```

## 9. Verification performed

The following checks were run on **2026-11-20**:

| Check | Result |
| --- | --- |
| Production frontend build | Passed with `npm run build` |
| Backend health on loopback | Passed |
| Tailscale service | Running, Automatic |
| MagicDNS / actual hostname | `desktop-hnnariq.taild21ac8.ts.net` |
| Serve status | HTTPS 443 -> `http://127.0.0.1:3000`, `(tailnet only)` |
| Funnel status | `(tailnet only)`, no public mapping |
| HTTPS page load | `200 OK` |
| HTTPS `/api/health` | `200 OK`, `My Personal Cloud`, storage writable |
| HTTPS login | `200 OK`; cookie `HttpOnly; Secure; SameSite=Lax` |
| HTTPS `/api/auth/me` with cookie | `200 OK` |
| Cross-origin POST with valid cookie | `403 origin_blocked` |
| HTTPS upload | `201`; probe auto-filed into **Photos** (`autoFiled: 1`) |
| HTTPS download | Byte-for-byte SHA-256 match; 68 bytes |
| Image preview Range request | `206 Partial Content`, `bytes 0-7/68` |
| PDF preview Range request | `206 Partial Content`, `bytes 0-1023/898457`, `application/pdf` |
| Folder create/rename/trash/permanent delete | All passed |
| File rename/trash/permanent delete | All passed; deleted file then returned 404 |
| Logout | `200`; next `/api/auth/me` returned `401` |
| Backend startup task | Registered; stop-then-`Start-ScheduledTask` test passed |
| Backend bind | `127.0.0.1:3000` only |
| Android device presence | `alis-s20-fe` is online in the tailnet |
| Android browser/upload/download | **Not executed by this agent; complete the section 12 checklist on the phone** |
| Full Windows reboot | **Not performed**; logon task and `--bg` Serve persistence are configured for it |
| Video preview | No video file existed during the test; image and PDF Range previews passed |

The temporary upload and folder use unique probe names and were permanently deleted after testing.

## 10. Troubleshooting

### `Tailscale is not installed or tailscale.exe could not be found`

Install Tailscale first (section 2). If it is installed, locate it:

```powershell
Get-Command tailscale.exe
Get-ChildItem 'C:\Program Files','C:\Program Files (x86)' -Filter tailscale.exe -Recurse -ErrorAction SilentlyContinue
```

Pass the path explicitly if needed:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\configure-tailscale-serve.ps1 -TailscaleExe 'C:\full\path\tailscale.exe'
```

### `Access is denied` or Serve command fails immediately

On Windows, Serve must be configured from an **Administrator** PowerShell window. Open PowerShell with **Run as administrator** and rerun. Do not run the whole backend as Administrator just to serve it.

### `Tailscale is not connected`

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' status
& 'C:\Program Files\Tailscale\tailscale.exe' up
```

Sign in again if the device key expired. Ensure the Windows and Android devices are in the same tailnet. If ExpressVPN is connected, temporarily disconnect it; two VPN tunnels can prevent Tailscale login.

### `tailscale status` reports `open \\.\pipe\ProtectedPrefix\Administrators\Tailscale\tailscaled: The system cannot find the file specified`

The Tailscale service process is alive but its local API never came up. The tray app, `tailscale status`, and Serve all fail, and no Tailscale adapter (`100.x.x.x`) exists on the PC. Confirm the daemon log first:

```powershell
Get-ChildItem "$env:ProgramData\Tailscale\Logs" |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 3 Name,Length,LastWriteTime
```

Repeated `Exception 0xc0000005` lines right after `wgengine.NewUserspaceEngine(tun "Tailscale")` mean `tailscaled.exe` is crash-looping at startup, so the service keeps looking `RUNNING` while the LocalAPI pipe is never created. A service restart alone does not fix that. Run the diagnostic, then the elevated repair:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-tailscale.ps1
```

```powershell
# Administrator PowerShell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-tailscale.ps1 -Repair
```

If the crash loop continues, reinstall Tailscale over the top (the node key in `C:\ProgramData\Tailscale\server-state.conf` is kept and no new sign-in is normally needed), then run `tailscale up` and rerun `scripts\configure-tailscale-serve.ps1`. If a reinstall does not stop the crash, stop other network filter software (third-party VPN clients and packet filters such as Astrill or ExpressVPN), then repair the system files from an Administrator PowerShell:

```powershell
sfc /scannow
DISM /Online /Cleanup-Image /RestoreHealth
```

### `401 Unauthorized: Tailscale already in use by ...`


A Tailscale UI process from another logged-in Windows session can claim the local API. Check:

```powershell
quser
Get-Process tailscale-ipn -ErrorAction SilentlyContinue
```

Sign out that Windows session, or stop the stale `tailscale-ipn.exe` from an Administrator PowerShell, then retry `tailscale status`. The setup above cleared a stale `black-pearl` session process so the active `My-Office` CLI could authenticate.

### `500 Internal Server Error: your Tailscale account does not support getting TLS certs`

HTTPS Certificates is disabled for the tailnet. Open <https://login.tailscale.com/admin/dns>, enable **HTTPS Certificates**, then verify:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' cert desktop-hnnariq.taild21ac8.ts.net
```

Then rerun the Serve setup. The `tailscale funnel status` command can show the same `(tailnet only)` mapping as `serve status`; it does not mean Funnel is public. A public mapping would be labelled `Funnel on`.

### Browser shows `ERR_CONNECTION_REFUSED` or `ERR_CONNECTION_TIMED_OUT`

1. Confirm Android Tailscale is connected.
2. Confirm the laptop is awake and connected to Tailscale.
3. Confirm the backend is listening only on loopback:

   ```powershell
   Get-NetTCPConnection -LocalPort 3000 -State Listen
   Invoke-RestMethod http://127.0.0.1:3000/api/health
   ```

4. Confirm Serve is configured:

   ```powershell
   & 'C:\Program Files\Tailscale\tailscale.exe' serve status
   ```

5. Use the exact MagicDNS name, not the Windows hostname or an IP address.

### HTTP 502 / `tailscale serve` is reachable but the app is down

Serve is running but the backend is not answering. Start it with `scripts\start-cloud.ps1`, then check `data\logs\server-*.err.log`. Also check that `D:` is mounted and `D:\MyCloudStorage` exists.

### HTTP 403 `origin_blocked`

Use the exact HTTPS URL and do not switch between `http://` and `https://` in the same tab. The CSRF check requires the `Origin` scheme to match the request scheme and the hostname to match `Host` or `X-Forwarded-Host`. Same-origin browser requests also carry `Sec-Fetch-Site: same-origin`, which is accepted when Serve rewrites those headers. If you use a reverse proxy other than Serve, make sure it forwards those headers correctly. Inspect `data\logs\origin-blocked.log` to see the rejected origin and forwarded host values. Do not disable the check.

### Login succeeds but the next request is unauthenticated

- Confirm the address bar is HTTPS and the cookie has `Secure`.
- Confirm the phone's clock is correct.
- Clear the site's cookies and sign in again.
- If `JWT_SECRET` was changed, all previous sessions are invalid by design.
- Confirm `tailscale serve status` targets the same running backend and that the backend was restarted after changing `.env`.

### HTTPS certificate warning

Tailscale Serve needs HTTPS certificates enabled for the tailnet. In the Tailscale admin console, enable **HTTPS Certificates** and **MagicDNS**, then rerun the Serve command. Do not click through a certificate warning as a permanent workaround.

### Upload fails

- Confirm `D:\MyCloudStorage` is writable and has free space.
- Check `MAX_UPLOAD_MB` and the per-file limit.
- Check the backend error log.
- Do not add a public proxy body-size limit; Serve itself does not require opening port 3000.

### Video preview does not play

The video format must be supported by the browser. The server supports HTTP Range requests, so MP4/WebM playback and seeking should work. Try downloading the file to confirm it is intact.

### Tailscale name does not resolve on Android

- Enable MagicDNS on the phone and laptop.
- Use the full DNS name from the admin console.
- Disable any VPN/private DNS that overrides MagicDNS.
- Confirm the tailnet is the same account.
- Try opening the URL while on mobile data with Tailscale connected.

### Funnel was accidentally enabled

Funnel is public and must not be used here. Inspect and remove it:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' funnel status
& 'C:\Program Files\Tailscale\tailscale.exe' funnel reset
& 'C:\Program Files\Tailscale\tailscale.exe' serve status
```

After resetting Funnel, reconfigure only Serve from section 4. Verify from outside the tailnet that the URL is not reachable.

## 11. Security checklist

### Confirmed in code and local tests

- [x] Backend binds to `127.0.0.1`, not `0.0.0.0` (verified with `Get-NetTCPConnection`).
- [x] No public domain is required.
- [x] Authentication is required for file, folder, browse, upload, and system routes.
- [x] File access includes owner checks in the backend.
- [x] Session cookie is `HttpOnly` and `SameSite=Lax`.
- [x] `Secure` is set on the real HTTPS login response (verified through Serve).
- [x] Same-origin CSRF protection blocks cross-origin POSTs (verified over HTTPS with `403`).
- [x] No wildcard CORS was added.
- [x] JWT secret and admin password remain server-side in `.env`.
- [x] HSTS, Helmet, and the same-origin CSP remain enabled.

### Tailnet controls

- [x] Tailscale Serve is configured; Funnel status shows `(tailnet only)`.
- [x] The real HTTPS URL serves the app and its API.
- [ ] Tailnet ACLs allow only the intended users/devices to reach this machine.
- [ ] Device key expiry / device approval is appropriate for your tailnet.
- [ ] No public router port forwarding was added.
- [ ] No Windows Firewall inbound rule for port 3000 was added.
- [ ] The URL does not load when Tailscale is disconnected (test this on Android).
- [ ] Port 3000 is not reachable from another LAN device by IP address.

Tailscale Serve isolates the service to the tailnet, but the application's password login is still required. Keep both layers.

Recommended extra checks:

```powershell
# Confirm only loopback is listening
Get-NetTCPConnection -LocalPort 3000 -State Listen |
  Select-Object LocalAddress,LocalPort

# Confirm Serve exists and Funnel does not
& 'C:\Program Files\Tailscale\tailscale.exe' serve status
& 'C:\Program Files\Tailscale\tailscale.exe' funnel status
```

If people or devices outside your tailnet can open the URL, stop and remove the Funnel configuration immediately. Do not continue using a publicly reachable URL.

## 12. Recovery, rollback, and acceptance checklist

### Stop remote access without stopping the app

In an elevated PowerShell window:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' serve --https=443 off
```

If that version does not support the `off` form, clear Serve configuration:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' serve reset
```

Local access on `http://127.0.0.1:3000` continues to work.

### Stop the backend

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-cloud.ps1
```

The script stops only a process whose command line contains `server/index.js`; it does not kill an unrelated service on port 3000.

### Restore after Windows restart

1. Sign in to Windows (the startup task is per-user and runs at sign-in).
2. Wait for Tailscale to connect; check `Get-Service Tailscale` and `tailscale status`.
3. Confirm the backend is healthy at `http://127.0.0.1:3000/api/health`.
4. Confirm `tailscale serve status` still shows the HTTPS 443 mapping.
5. Open `https://<actual-hostname>/` on the phone and sign in.

If the Serve mapping disappeared, rerun the elevated Serve command. If the backend did not start, run `scripts\start-cloud.ps1` and read its logs.

### Final acceptance checklist

- [x] `npm run build` succeeds.
- [x] Local website works at `http://127.0.0.1:3000`.
- [x] Tailscale is installed, signed in, and connected on Windows.
- [x] MagicDNS and HTTPS Certificates are enabled.
- [x] Actual hostname was read from `tailscale status --json` (not hardcoded).
- [x] `tailscale serve status` shows HTTPS 443 to `http://127.0.0.1:3000`.
- [x] `tailscale funnel status` shows no public mapping.
- [x] `https://desktop-hnnariq.taild21ac8.ts.net/api/health` returns `My Personal Cloud`.
- [x] Login, upload, download, image/PDF preview, folder create/rename/delete, and logout work over HTTPS.
- [x] Uploaded files are stored under `D:\MyCloudStorage` (probe verified, then removed).
- [ ] Android connects over mobile data with Tailscale enabled.
- [ ] Dashboard, file listing, upload, download, image/video/PDF preview, folder creation, rename, and delete work from the Android browser.
- [ ] The URL is not reachable when Tailscale is disconnected.
- [ ] After a full Windows restart and sign-in, the backend and Serve work again.

Do not mark the Android portion accepted until every unchecked item above has been tested on the phone. The Windows HTTPS, authentication, file, and startup paths are verified.

## 13. Files changed for this setup

- `server/index.js` - trust proxy restricted to loopback; proxy-aware same-origin CSRF check; startup command hint.
- `.env.example` - documents keeping the backend on loopback for Serve.
- `scripts/start-cloud.ps1` - background production start with logs and health check.
- `scripts/stop-cloud.ps1` - safely stop only this app's backend.
- `scripts/install-startup-task.ps1` - explicit, optional per-user logon task.
- `scripts/configure-tailscale-serve.ps1` - locate Tailscale, read the real DNS name, configure Serve, verify HTTPS, and save the URL.
- `TAILSCALE_SETUP.md` - this guide.

No database schema, storage path, stored file, or existing credential was changed by this setup. The verification logins created and revoked temporary session/activity records, as normal login/logout would.
