# Security

- The Express backend binds only to `127.0.0.1`.
- Tailscale Serve provides private tailnet HTTPS access.
- Tailscale Funnel and public port forwarding are not used.
- Passwords are hashed with bcrypt.
- Authentication uses HttpOnly cookies and server-side sessions.
- Mutating API requests are protected by same-origin and CSRF checks.
- Setup passwords are not persisted in the desktop configuration.
- Storage and database paths are separate from application installation files.

Anyone able to access the tailnet must still authenticate to Personal Cloud.
