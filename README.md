<p align="center">
<img src="assets/banner.svg" alt="Kiro Desk banner" width="100%"/>
</p>

<p align="center">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow.svg" alt="License: MIT"/></a>
<a href="https://github.com/luandnh/kiro-desk/actions/workflows/test.yml"><img src="https://github.com/luandnh/kiro-desk/actions/workflows/test.yml/badge.svg" alt="Tests"/></a>
</p>

<p align="center">
<a href="README.vi.md">Đọc bằng tiếng Việt</a>
</p>

A web workspace for [`kiro-cli`](https://kiro.dev) over its Agent Client Protocol (ACP). Start a long Kiro task and it keeps running server-side; on reconnect, the client replays exactly what it missed.

## Features

- **Chats**: search, rename, pin, group by date, edit, and branch conversations. Idle sessions go dormant and resume on demand.
- **Projects**: group chats by folder inside `fileRoot`. Start a new chat in a recent project, add a folder, or use an empty Scratch workspace. Deleting a project keeps its chats (moving them to Scratch) and never touches your files.
- **External sessions**: browse and read sessions started in the terminal or Kiro IDE, and continue one in Kiro Desk when kiro allows it. Deleting an adopted chat leaves the original session intact in kiro.
- **Conversation actions & export**: copy messages, branch from any turn, and export full conversations as Markdown.
- **Model, effort, and agent**: select per chat, with titles from kiro and live context usage and credits.
- **Rich rendering**: Markdown, LaTeX, Mermaid diagrams, syntax-highlighted code blocks, tool-call summaries, a workspace file browser, subagent transcripts, inline interactive widgets (`show_widget`), and option prompts (`show_choice`).
- **Settings**: manage kiro defaults, MCP servers, skills, and logged-in devices.
- **Appearance**: light, dark, or system theme and standard or wide chat column, saved in the browser.
- **PWA**: installable to desktop or home screen.

## Install & Run

Requires Node 24+ and [`kiro-cli`](https://kiro.dev) 3.x (installed and logged in).

```bash
git clone https://github.com/luandnh/kiro-desk.git
cd kiro-desk
npm install
npm run build
npm start                  # prints an access token and the URL to open
```

You can also link the CLI globally from the checkout:

```bash
npm link --workspace @luandnh/kiro-desk
kiro-desk                  # starts the server in the foreground
kiro-desk service install  # optional: install as a systemd user service
```

| Command | Description |
|---|---|
| `kiro-desk start` | Run the server in the foreground (default) |
| `kiro-desk token` | Print the access token |
| `kiro-desk reset-token [value]` | Set a new token and sign every device out |
| `kiro-desk doctor` | Check kiro-cli, settings, data directory, web app, and MCP server |
| `kiro-desk mcp` | Run the widget MCP server on stdio (kiro spawns this for you) |
| `kiro-desk service install \| uninstall \| status` | Manage the systemd user service |

The `kiro-desk` agent gets the widget tools automatically. To enable them for another agent:

```bash
kiro-cli mcp add --name kiro-desk --agent <agent> --command kiro-desk --args mcp
```

## Configuration

Settings live in `~/.config/kiro-desk/config.json` (written `0600`). Launch-specific settings can also be set via environment variables, which override the file.

| Config key | Variable | Default | Description |
|---|---|---|---|
| `host` | `KIRO_DESK_HOST` | `0.0.0.0` | Bind address |
| `port` | `KIRO_DESK_PORT` | `4319` | Server port |
| `token` | `KIRO_DESK_TOKEN` | _(generated)_ | Exchanged at login for a per-device cookie |
| `kiroBin` | `KIRO_DESK_KIRO_BIN` | `kiro-cli` | Path to `kiro-cli` |
| `defaultCwd` | | cwd | Working directory for new chats |
| `defaultAgent` | | `kiro-desk` | Agent for new chats when kiro's `chat.defaultAgent` is unset |
| `fileRoot` | | `/` | Root directory the file browser and projects are confined to |
| `kiroSessionsDir` | | `~/.kiro/sessions` | kiro's session directory |
| `maxLiveSessions` | | `6` | Maximum concurrent kiro processes |
| `maxUploadBytes` | | `104857600` | Largest allowed upload size (bytes) |
| _(env only)_ | `KIRO_DESK_DATA_DIR` | `~/.kiro-desk` | Where `kiro-desk.db` and uploads live |
| _(env only)_ | `KIRO_DESK_WEB_DIST` | beside bundle | Built web app directory to serve |

Beyond your LAN, place a TLS reverse proxy in front that forwards WebSocket upgrades with a long read timeout. The PWA requires HTTPS.

## Security

Kiro Desk allows every tool call kiro asks permission for, once, so treat access to Kiro Desk as equivalent to a shell on the machine. kiro's deny rules still apply, and no "always allow" rule is saved. The access token is stored only as a hash, and `/api/login` rate-limits failures per address. See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Development

```bash
npm install
KIRO_DESK_TOKEN=dev npm run dev   # run server and web dev servers together
npm run typecheck                 # type-check all workspaces
npm test                          # run unit and DOM tests
npm run build                     # build shared, web, and server bundle
npm run e2e                       # end-to-end replay test
```

Workspaces:
- `shared/` — shared protocol and DTO types
- `web/` — React 18 + Zustand 5 + Vite 6 frontend
- `server/` — Fastify 5 + WebSocket backend and CLI

Design tokens and UI conventions are documented in [DESIGN.md](DESIGN.md) and [PRODUCT.md](PRODUCT.md). Architecture and development guidelines live in [AGENTS.md](AGENTS.md).

## Attribution

Kiro Desk is a derivative work based on [casper](https://github.com/joeyshi12/casper) by Joey Shi, extended with additional features and a redesigned UI.

## License

MIT. See [LICENSE](LICENSE).
