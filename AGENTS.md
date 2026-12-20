# AGENTS.md

Kiro Desk is a web client for `kiro-cli` over the Agent Client Protocol: a long task keeps running
server-side, and on reconnect the client replays what it missed.

Rust (edition 2024, >= 1.85) + Node 24+ (for frontend tooling & DOM tests). Cargo workspaces:
`crates/kiro-desk-{core,mcp,server,cli}` + `src-tauri/` (Tauri v2 desktop app). npm workspaces:
`shared/` types, `web/` React 19 + zustand 5 + Vite 8.

**What Kiro Desk does, how to install and configure it, and the full settings table live in
[README.md](README.md).** Facts belong there once; this file is procedure, rules and the things
that are only learned the hard way. It is loaded into every turn's context, so keep additions
short and durable.

## Setup and commands

```bash
npm install
KIRO_DESK_TOKEN=dev npm run dev   # Rust backend + web dev server together
npm run build                     # build shared types and web bundle (web/dist)
npm test                          # node --test over tests/**/*.test.ts via tsx
npm run test:rust                 # cargo test --workspace
npm run typecheck                 # all TS workspaces
npm run dev:tauri                 # launch Tauri v2 desktop app in dev mode
npm run build:tauri               # build native Tauri v2 installers
```

`unset NODE_ENV` first: a stray `production` breaks installs and builds here.

## Testing and verification

- Run `npm run build`, `npm test`, `npm run typecheck`, `cargo fmt --all -- --check`,
  `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo test --workspace` before
  reporting a change as done. For unused TS code too:
  `npx tsc -p <ws>/tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters`.
- Never report a pass you didn't watch happen. Quote the failing command instead.
- Tests live in `tests/` and import from source. Components can be rendered: `tests/transcript-dom.test.ts`
  is the worked example. Two things bite. Run from the repo root, tsx never reads `web/tsconfig.json`, so
  JSX compiles with the classic runtime and rendering throws `React is not defined` unless the test sets
  `globalThis.React` before importing the component. And jsdom computes no layout — `scrollHeight` and
  `clientHeight` are `0` for everything — so any geometry has to be defined on the element by hand.
- A DOM test proves wiring, not layout. Anything that depends on real measurement or paint timing, such as
  holding scroll position across a prepend, still needs a browser the suite doesn't have.
- Each test file gets its own process, so anything sharing state across files contends: point
  `config.kiroDeskDataDir` and `config.kiroSessionsDir` at per-file temp directories rather than the
  developer's real ones.
- Don't assert on a fixed sleep. Poll to a deadline, or the suite passes locally and fails on CI.
- Throwaway probe scripts must sit inside the repo to resolve modules. Delete them when done.

## Code style

- Keep logic simple but not fragile. Comments should be used sparingly and should stay short.
- Match existing style and dependencies. A new dependency needs a reason.
- Prefer deleting to deprecating; there is no external API to keep stable.
- Fix causes, not symptoms, and keep a change no larger than the problem.

## Commits and PRs

- Commit only when asked. Push only when asked: each push is authorised once, not standing permission.
- Keep each commit small and auditable: one reviewable idea that stands on its own. Split unrelated
  concerns even when they arrive together.
- **Branch names**: `<type>/<short-kebab-description>`, lowercase ASCII, English, at most ~5 words.
  Types: `feat`, `fix`, `hotfix`, `refactor`, `perf`, `docs`, `test`, `chore`, `release`.
  Good: `feat/composer-file-mentions`, `fix/settings-pane-scroll`. Bad: `Feature/User_Login`, `fix-bug`.
  There is no `develop`; every branch starts from `main` and returns to it.
- **Commit messages** follow Conventional Commits: `<type>(<scope>): <subject>`, plus an optional body
  and footer. Types: `feat`, `fix`, `refactor`, `perf`, `style`, `docs`, `test`, `build`, `ci`,
  `chore`, `revert`. Scope is optional and lowercase: `web`, `server`, `shared`, `deps`, `readme`.
  Subject: imperative present tense (`add`, not `added`), lowercase after the colon, no trailing
  period, under 72 characters. The body says what was wrong and why the change fixes it, wrapped at
  ~90 columns. A breaking change adds `!` (`feat(api)!: ...`) and a `BREAKING CHANGE:` footer.
  Good: `feat(web): add composer file mentions`, `docs(readme): add demo GIFs`.
  Bad: `update code`, `fixed bug login.`, `feat: add login, fix footer, bump deps`.
  `./scripts/install-hooks.sh` installs a `commit-msg` hook that rejects a malformed header.
- Work lands through a PR from a branch, not a push to `main` — except the repo owner's (`luandnh`)
  own coding agent, which may push directly to `main` without opening a PR (still verifying first
  and never force-pushing `main`). When opening a PR, its title uses the same
  `<type>(<scope>): <subject>` form, under 70 characters, and the description holds what changed, what
  was tested, anything left blocked, and a screenshot or GIF for UI changes.
- Merge with squash unless the commits are a deliberate stack. Delete the branch after merging.
- Never `git push --force` to `main`; on your own branch use `--force-with-lease`. Rebase on `main`
  before opening the PR. Never commit secrets, `.env`, `node_modules`, `dist`, or `.DS_Store`.
- Group tightly coupled commits into one PR. A change and its tests, or a refactor and the note that
  explains it, review better together than apart; only genuinely independent work gets its own PR.
- More than one PR means a stack, so the set merges together once review is done: `gh stack init
  <bottom..top>` adopts the branches, then `gh stack submit` registers the stack. Chaining `--base` by
  hand is not a stack - without submit there is nothing to merge as a unit, and `gh stack view` is how
  you check.

## Boundaries

**Always**

- Verify with the project's own commands, and say which ones you ran.
- Keep new filesystem routes inside the `config.fileRoot` check.
- Treat any new network-reachable route as needing auth: Kiro Desk allows every tool call kiro
  asks permission for, so access to it is equivalent to a shell on the machine.

**Ask first**

- Committing, pushing, and anything that rewrites published history.
- Adding a dependency, or changing a security boundary, a status code, or an on-the-wire message.
- Restarting the service, or writing into the installed copy under the nvm prefix.

**Never**

- Widen the `0600` on the settings file or `kiro-desk.db`, or weaken how the token is stored and compared.
- Write into `~/.kiro-desk` from a test, or leave fixtures in the developer's real `~/.kiro`.
- Report a check as passing without having watched it pass.

## Design taste

- The design sources are [DESIGN.md](DESIGN.md) (tokens, components, rules) and [PRODUCT.md](PRODUCT.md) (users, purpose).
- Widgets and animations may move, but **never change height**. Layout shift is the unforgivable bug.
- A global `prefers-reduced-motion` rule neutralises animation with `!important`. No per-selector overrides.
- Prefer SVG icons over character icons.

## Architecture notes

- **Sessions live in kiro's files.** kiro keeps each in `~/.kiro/sessions/<hash of the first
  cwd>/<id>/` (`session.json`, `messages.jsonl`, and `sub-executions/<id>.jsonl` per subagent).
  `kiro-desk.db` holds only what kiro doesn't: `chats` (the session binding, title and cwd
  overrides, and the pin), `logins`, `message_attachments`, `turn_endings` (turns that failed or were
  stopped, of which kiro keeps only what it had finished), and `kiro_models` (the name and
  effort levels kiro last reported per model, which `--list-models` lacks). `session/load` of an id kiro has not
  stored starts an empty session under it, which is what `isLoadable` guards a reload against.
  kiro 2.x's old files sit in `~/.kiro/sessions/cli/`, which is not read. Sessions kiro copied in
  from them repeat, after each old compaction, the turns 2.x kept in context; `kiroV3Files.ts`
  skips those copies.
- **kiro over ACP** (`KiroProcess`) runs `kiro-cli acp --agent-engine v3`. The agent and model are
  `_meta.kiro` session inputs, not launch flags, and V3 rejects the old flags. On load kiro keeps
  the session's own mode and model. Every request kiro sends needs an answer: permissions are
  allowed once, anything else gets a JSON-RPC error, except a show_choice call's
  `_kiro/mcp/elicitation`. That one is held until the user picks or types an answer, or the
  turn stops, which is what keeps the call, and the turn, waiting on them. kiro sends a subagent's own updates on the
  parent's session tagged `_meta.kiro.agentSubtaskId`; they update the subagent's row and must
  not reach the chat's event log.
- **Branch and rewind both use `session/fork`**, which answers with the new id only. The copy
  then needs a `session/load`, and it starts on model `auto` with no effort, so Kiro Desk sets the
  chat's model and effort again. kiro ignores `chat.modelDefaults` over ACP, so Kiro Desk passes
  the effort itself.
- **One title resolver**, `shared/src/titles.ts`. Don't add a second precedence chain. The same goes
  for a session summary: `summaryOf` in `SessionManager` is the only place one is assembled.
- Store updates go through `applyEvent`, which drops anything whose `seq` it has seen. Work that
  bypasses it is discarded silently.
- **Confined file access** is one sequence in `crates/kiro-desk-core/src/confined_file.rs`, and it takes two sets
  of roots on purpose: lexical (the session cwd, so `../` can't leave the project) and real (fileRoot,
  checked after symlinks). Collapsing them stops serving symlinks that legitimately leave a workspace.
- A `transform` on an ancestor becomes the containing block for `position: fixed`, which is why modals
  portal to `document.body`.
- The agent prompt is `assets/agents/prompt.txt`: plain text in XML-style sections, no markdown. It
  installs to `~/.kiro/agents/kiro-desk.json` at startup and only overwrites while the on-disk copy still
  hashes to Kiro Desk's stamp. It must carry no `allowedTools` or `toolsSettings`: kiro V3 skips an
  agent with either. kiro reads it at spawn, so changes need a restart *and* a new session.

## Install and restart

- The service runs the registry copy under the nvm prefix, not this checkout. Web assets are read per
  request, so swapping `dist/web` and refreshing is enough; server changes need a restart.
- The version is baked in at build time, so a hand-swapped `dist` misreports it.
- Restart only from a detached transient unit (`systemd-run --user --collect --unit=...`), because the
  chat itself runs inside `kiro-desk.service`. Do all verifiable work before dispatching it.
