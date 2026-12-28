# Security policy

Security fixes target the latest release and the main branch.

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/NexoraForgeStudio/EasyShot/security/advisories/new) when available. If the form is unavailable, open an issue asking for a private channel without including vulnerability details. Wait for a maintainer to arrange that channel before sharing the report.

Include the affected version, operating system, impact, and a minimal reproduction using synthetic data. Remove tokens, real screenshots, clipboard data, project files, and identifying paths from any logs.

## Running EasyShot safely

- Grant screen, input, microphone, and camera permissions only for features you use.
- Keep the optional automation API disabled unless you need it. Use a strong, unique token and never expose the loopback service through a public proxy.
- If a token is disclosed, revoke it with the issuer. For local API access, restart EasyShot with a new token or unset the variable. Removing a commit does not revoke credentials.
- Treat development builds as local builds. Verify the publisher and signature before installing distributed binaries.
