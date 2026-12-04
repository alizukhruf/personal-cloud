# Troubleshooting

## Backend unavailable

Verify `http://127.0.0.1:3000/api/health`. The backend must listen on `127.0.0.1`, not `0.0.0.0`.

## Port 3000 conflict

Find the process using port 3000:

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen
```

Stop the conflicting process or change Personal Cloud's configured port.

## Tailscale not connected

Open Tailscale, complete sign-in, and verify `tailscale status --json`.

Remote access is available only after Tailscale is connected and Serve has been configured. Funnel must remain disabled.

When `tailscale status` reports `open \\.\pipe\ProtectedPrefix\Administrators\Tailscale\tailscaled: The system cannot find the file specified`, the service is running but its daemon is crash-looping. Diagnose and repair it:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-tailscale.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\repair-tailscale.ps1 -Repair   # Administrator PowerShell
```

See the Tailscale section of `TAILSCALE_SETUP.md` when a reinstall is needed.

## Storage permission failure

Choose a writable storage folder and verify free disk space.
