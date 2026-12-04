# Migration guide

To move Personal Cloud to another Windows computer:

1. Stop the backend.
2. Back up the database directory and uploaded storage folder.
3. Install Personal Cloud on the new computer.
4. Restore the database and storage only after confirming the destination is empty or acceptable.
5. Start Personal Cloud and verify login, files, and database records.
6. Install and authorize Tailscale separately on the new computer.
7. Configure Tailscale Serve and verify the actual HTTPS URL.

Never copy Tailscale device identity or authentication credentials between computers.
