# Changelog

All notable changes to Kiro Desk will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.4.2] - 2026-12-22

### Fixed
- **Flaky DOM tests**: throwaway session controllers no longer leave chat-list refresh timers behind to fire into the next test, and the directory picker tests wait out the listing debounce before asserting.

## [1.4.1] - 2026-12-22

### Added
- **Unified Desktop Titlebar & Window Controls**: Custom unified titlebar with update badge, quit/close-to-tray settings, Open in Editor/Terminal IPC, and crash recovery (`SQLite PRAGMA quick_check`, `0600` backups, `ErrorBoundary`).
- **Server APIs**: Chat archive and icon migrations/routes, confined filesystem create/rename/delete, git `--numstat` stats, and `GET /api/chats/{id}/kiro-config`.
- **Workspace Upgrades**: Shiki inline/side-by-side `DiffViewer`, line numbers and jump-to-file, and FileTree git badges, CRUD, context menu, hidden toggle, collapse/expand, and drag payloads.
- **Command Palette & Chat UX**: `Cmd+K` command palette with frecency, `/close` thread archiving, `ThreadIconPicker`, `KiroConfigPanel` Config tab, `PlanHandoffBanner` at >=30% context, drag-and-drop context pills, and error shake animation.
- **Integrated PTY Terminal**: `/ws/chats/{id}/terminal` with a lazy-loaded `@xterm/xterm` panel toggled by `` Ctrl+` ``.

### Fixed
- Removed the duplicate maximize button from page headers; macOS maximize now fills the active monitor work area and restores exact prior bounds.

## [1.4.0] - 2026-12-21

### Added
- **Agent Office**: Per-session pixel office (`/c/:chatId/office`, opened from the chat header) and shared live-session office (`/office`, opened from the sidebar). The server tracks main-agent and subagent activity (reading, searching, editing, running, web, planning, delegating, waiting, compacting, idle/done/failed/stopped) without exposing raw input, output, or prompt content; `office_changed` events replay by cursor, `GET /api/chats/{id}/office` serves live/dormant snapshots, and `OfficeHub` + `GET /api/office` + `/ws/office` stream live sessions. The web app renders a fixed 16:9 Canvas 2D office with procedural pixel sprites and theme-token colours, stable seats and zones, A* movement, station queues, delegation/return interactions, accessible text lists, and reduced-motion/visibility pausing. Both views have independent per-browser toggles in **Settings → General → Agent office** (default on) that hide entry points and redirect disabled routes.
- README additions in `README.md` and `README.vi.md` documenting Agent Office.

## [1.3.1] - 2026-12-21

### Fixed
- Gated macOS-only `DEFAULT_WINDOW_WIDTH`/`DEFAULT_WINDOW_HEIGHT` imports in `src-tauri/src/lib.rs` with `#[cfg(any(target_os = "macos", test))]` so Linux and Windows builds pass `-D warnings`.

## [1.3.0] - 2026-12-21

### Added
- **Resizable Left Sidebar & Right Workspace Panel**: Drag or keyboard-adjust both the left sidebar (`200–420px`) and right workspace panel (`240–640px`) on desktop with viewport-safe clamping, double-click/Enter reset to defaults, and `localStorage` persistence.
- **Desktop Window Maximize Toggle & Titlebar Double-Click**: Toggle maximize/restore in the Tauri v2 desktop app via header double-click (`.sidebar-head`, `.chat-head`, `.chats-head`, `.wsp-tabs`) or the desktop-only header maximize button, with deterministic macOS monitor work-area sizing and saved restore bounds.
- **Fuzzy ("Like") Directory Picker & Repo Branch Badges**: Upgraded `GET /api/fs/dirs` and `DirectoryPicker` from prefix-only matching to ranked case-insensitive substring and fuzzy subsequence matching with instant local filtering, match highlights, clear button, folder icons, and fast `.git/HEAD` branch badges.
- **Composer Git Branch Indicator**: Displays the checked-out Git branch right inside the composer box for active chats (clicking opens `Changes` and refreshes after turns) and selected draft projects (`GET /api/projects/{id}/git`).
- **Workflow Panel & Slash Discovery**: Added a `Workflow` tab to `WorkspacePanel` showing the live `todo_list` task checklist, subagent pipeline, and discovered project + global workflows/prompts/skills (`GET /api/chats/{id}/workflows` covering `.kiro/prompts`, `.kiro/workflows`, `.agents/workflows`, `.kiro/skills`, `.agents/skills`, and `~/.kiro/*`) with preview, one-click Insert, and `/` Composer autocomplete integration.

## [1.2.3] - 2026-12-21

### Changed
- **46% smaller desktop bundle (`43.8 MiB` → `23.8 MiB`)**: Switched `highlightWorker` from full `shiki` to `shiki/core` + `shiki/engine/javascript` with 2 bundled themes and 49 on-demand languages (cutting `web/dist` from 15 MB / 413 files to 8.7 MB / 205 files and removing `onig.wasm`), and enabled size-optimized Rust release profile (`opt-level = "s"`, `lto = "thin"`, `codegen-units = 1`, `strip = "symbols"`, `panic = "abort"`).

## [1.2.2] - 2026-12-21

### Added
- **Signed Auto-Updater (`tauri-plugin-updater`)**: In-app update checks and 1-click signed installs from GitHub Releases (`latest.json`) via **Settings → Desktop → App updates** and **Tray → Check for Updates…**, with GitHub Releases API fallback on unsigned builds.
- **One-line installer & Homebrew Tap**: Added `scripts/install.sh` (CLI + `--app` macOS `.dmg` install) and Homebrew Formula/Cask templates under `packaging/homebrew/`.
- Updated `README.md` and `README.vi.md` install guides to point directly to GitHub Releases and `install.sh`.

## [1.2.1] - 2026-12-21

### Removed
- Removed legacy Electron desktop app (`desktop/`), Node.js backend (`server/`), and npm publish job; Kiro Desk now ships exclusively as the native Rust CLI (`kiro-desk`) and Tauri v2 desktop installers via GitHub Releases.

## [1.2.0] - 2026-12-21

### Added
- **Native Rust Backend (`crates/`)**: Full Axum + Tokio + bundled SQLite/FTS5 backend (`kiro-desk-core`, `kiro-desk-mcp`, `kiro-desk-server`, `kiro-desk-cli`) with HTTP, WebSocket, ACP v3, MCP stdio (`show_widget`, `show_choice` elicitation), and SQLite contract parity plus a standalone `kiro-desk` Rust CLI binary.
- **Tauri v2 Desktop App (`src-tauri/`)**: Lightweight native desktop shell embedding `kiro-desk-server` in-process with loopback-only single-use WebView cookie bootstrap, self-contained MCP stdio dispatch, macOS overlay titlebar + template tray icon, native OS notifications, Launch at Login, Allow LAN access toggle with OS-clipboard-only token copy, and transparent `window.kiroDesktop` renderer bridge parity.
- **Electron Desktop App (`desktop/`)**: Desktop wrapper with macOS overlay titlebar, monochrome tray icon, native notifications, OS folder picker, Launch at Login, and Desktop Settings card for LAN access.
- **CI & Cross-Platform Release Matrix**: Added Rust format/clippy/test/parity CI job (`.github/workflows/test.yml`) and cross-platform Tauri installer + Rust CLI binary release jobs for macOS, Linux, and Windows (`.github/workflows/release.yml`).

## [1.1.0] - 2026-12-20

### Added
- **Tabbed Workspace Panel (`Files` | `Changes` | `Artifacts`)**: Inspect Git status and inline unified diffs, stage/unstage/discard files, commit from the browser, and browse session artifacts (`show_widget`, Mermaid diagrams, written/edited files).
- **Interactive "Ask Kiro" selection**: Highlight code or text in `FilePreview` to insert `@path#Lstart-Lend` and a fenced snippet into the Composer.
- **Centralized Approvals**: Approve/deny pending tool permissions and answer `show_choice` prompts inline on `/activity` without switching chats.
- **Prompt Queue**: Queue follow-up prompts while a turn runs (`Queue` / `Cmd/Ctrl+Enter`), edit or remove queued items, and auto-dispatch them sequentially as each turn finishes.
- **Branch Lineage Switcher**: Persist `parentChatId` and `branchedFromMessageId` on branched chats with a header popover to jump between parent and child branches.
- **Project Home & Steering Editor (`/p/:projectId/overview`)**: View project chats, 30-day usage stats, and edit `AGENTS.md` and `.kiro/steering/*.md` inline (confined to `fileRoot`).
- **Global Shortcuts & Prompt History**: Added `Cmd/Ctrl+K` (Search), `Cmd/Ctrl+Shift+O` (New chat), `Cmd/Ctrl+B` (Sidebar), `Cmd/Ctrl+Shift+F` (Workspace panel), `?` (`ShortcutsModal`), and `↑`/`↓` prompt history recall in an empty Composer.
- **Per-Message Model Badge & Temporary Chat**: Show a zero-shift model badge inside the assistant action row on multi-model chats, and add a Temporary chat (`ephemeral`) toggle kept out of persistent sidebar history.
- Feature demo GIFs (`workspace.gif` and `workflow.gif`) in `README.md` and `README.vi.md`.

### Changed
- Upgraded dependencies: React & ReactDOM 19, TypeScript 7 (`tsconfig.base.json` migrated off deprecated `baseUrl`), Vite 8 & `@vitejs/plugin-react` 6, Pino 10, `@fastify/websocket` 11.3.8, and GitHub Actions (`checkout@v7`, `setup-node@v7`).

## [1.0.1] - 2026-12-19

### Fixed
- README images and links use absolute URLs so they render on the npm package page.

## [1.0.0] - 2026-12-19

### Added
- Rebranded as **Kiro Desk** with custom ghost-on-desk vector logo, PWA icons, favicon, and README banner.
- Bilingual documentation (`README.md` and `README.vi.md`).
- Projects: group chats by folder inside `fileRoot` with a Scratch workspace fallback.
- External sessions: browse, filter, read, and adopt sessions created in the terminal or Kiro IDE.
- Conversation actions and Markdown export (copy, branch, export message/conversation).
- Revamped UI with light/dark/system themes, selectable chat width, theme-aware code highlighting, Mermaid diagrams, and widget theming.
- Community and repository health files (`SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `.editorconfig`, issue/PR templates, Dependabot).

### Changed
- Package, CLI binary, environment variable prefix (`KIRO_DESK_*`), config/data directories (`~/.config/kiro-desk`, `~/.kiro-desk`), database (`kiro-desk.db`), systemd service (`kiro-desk.service`), and kiro agent (`kiro-desk`) aligned under the Kiro Desk brand.
- Kept CI workflow focused on multi-version Node testing (`.github/workflows/test.yml`).

### Attribution
- Derived from [casper](https://github.com/joeyshi12/casper) by Joey Shi under the MIT License.
