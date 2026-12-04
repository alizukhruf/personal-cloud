# Installation

The Windows build produces two per-user installers in `release` (version 1.0.1) plus
one ZIP that bundles them for copying to another PC:

```text
Personal-Cloud-Setup-1.0.1-x64.exe
Personal-Cloud-Server-Manager-Setup-1.0.1-x64.exe
Personal-Cloud-Desktop-1.0.1-x64.zip
```

Copy `Personal-Cloud-Desktop-1.0.1-x64.zip` to the target Windows 10/11 x64 machine,
extract it, read `INSTALL.txt` for the install order and confirm both files against
`SHA256SUMS.txt`:

```powershell
Get-FileHash -Algorithm SHA256 .\Personal-Cloud-Setup-1.0.1-x64.exe
```

The ZIP also carries `README.md`, so the target PC needs no network access and no
Node.js. Both installers are per-user, so no administrator rights are needed. Run
`Personal-Cloud-Setup-1.0.1-x64.exe` first, then (optionally) the Server Manager
installer. Running a newer installer over an existing installation upgrades it
and keeps your storage, database and settings.

Choose an installation directory and follow the setup wizard:

1. Select a storage folder.
2. Create the administrator account.
3. Wait for the loopback backend to become healthy.
4. Open the Personal Cloud dashboard.

Personal data is stored outside the program directory. Uninstalling does not delete storage or the database.
