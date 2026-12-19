# Security Policy

## Security Model

Kiro Desk approves tool-call permission requests from `kiro-cli` once per request, so access to Kiro Desk is equivalent to shell access on the host machine.

- Keep `~/.config/kiro-desk/config.json` and `~/.kiro-desk/kiro-desk.db` at mode `0600`.
- Restrict `fileRoot` in `~/.config/kiro-desk/config.json` when you want to confine file browsing and projects to a specific directory tree.
- Never expose Kiro Desk directly to the public internet without a TLS reverse proxy and a strong access token.
- `/api/login` rate-limits failed login attempts per address, and tokens are stored only as hashes.

## Reporting a Vulnerability

If you discover a security vulnerability, please do not open a public issue. Report it privately through [GitHub Security Advisories](https://github.com/luandnh/kiro-desk/security/advisories/new) with reproduction steps, impact, and any suggested fix.
