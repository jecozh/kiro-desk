# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Facts below marked (inferred) come from the README and AGENTS.md, not from an interview; correct them if wrong.

- Primary user (inferred): a developer who runs `kiro-cli` on their own machine or server and opens Kiro Desk from a laptop browser or a phone (installed PWA) to start long agent tasks, leave, and come back to see what happened. Usually one person with several devices and many repositories.
- Job (inferred): direct a coding agent across several repos, read long transcripts, tool calls and diffs, answer the agent's questions (`show_choice`), and keep several chats going.

## Product Purpose

Kiro Desk is a web client for `kiro-cli` over the Agent Client Protocol. A long task keeps running server-side; on reconnect the client replays exactly what it missed. Success is that the user can leave, return on any device, and find the chat exactly as the work left it, working on the right repository.

## Positioning

Turns keep running on the user's own machine while the browser is only a viewer; dropping the connection never stops work, and reconnecting replays the gap. A hosted chat product cannot truthfully claim that the agent works in the user's own folders with the user's own shell.

## Operating Context

- At a desk (inferred): wide screen beside an editor or terminal, reading long transcripts, tool-call groups, diffs, file trees and previews.
- Away from the desk (inferred): a phone over a reverse proxy with HTTPS, installed as a PWA, on flaky connections.
- Access to Kiro Desk is equivalent to a shell on the host. Authentication is a per-device cookie issued from a shared token.

## Capabilities and Constraints

- Capabilities: chats you can search, rename, pin, branch and rewind; projects (one folder, many chats) plus a Scratch workspace; model, effort and agent pickers; tool-call grouping; subagent transcripts; sandboxed inline widgets (`show_widget`); `show_choice` questions that wait for an answer; a workspace file tree and preview; settings, MCP servers and devices.
- Stack: React 19, zustand 5, react-router 7, Vite 8, plain CSS in `web/src/styles/`; no new dependency without a reason.
- Interface rules that must be preserved: widgets and animations may move but never change height (layout shift is the unforgivable bug); icons are SVG; one global `prefers-reduced-motion` rule, no per-selector overrides.
- Code that takes its colors from CSS variables or from a theme and therefore must follow any theme change: sandboxed widgets, code highlighting, Mermaid diagrams, SVG components.

## Brand Commitments

- Name Kiro Desk; mark at `web/public/logo.svg`; README banner `assets/banner.svg`.
- Identity direction: the **Operator's Console** (see DESIGN.md). The calm readability of a ChatGPT-style chat is the baseline, but identity comes from information design, not colour: the transcript is a work log, the workspace is the frame, and mono is the voice of the machine. No new colours; the neutral palette and the One Accent Rule stay.
- The product owner confirmed that the Operator's Console supersedes the earlier binding request to look and feel close to ChatGPT.
- Binding requests from the user for this redesign: the Operator's Console direction; the chat body's width is selectable (standard and wide) instead of fixed; a light mode and a dark mode.

## Evidence on Hand

- README.md, `assets/banner.svg`, `assets/demo.gif`, and the running app. There are no testimonials, metrics or case studies; none may be invented.

## Product Principles

1. Never lose the user's place: replay, stable layout, no jumps.
2. The agent's output is the content; chrome stays out of its way.
3. One product from a phone to a wide monitor, not two.
4. Say plainly where the agent works and what it is allowed to do.
5. Quiet by default; density where the user is reading or deciding.

## Accessibility & Inclusion

- Keyboard operable controls and visible focus (inferred).
- Readable contrast in both light and dark (inferred).
- Motion reduced through the single global `prefers-reduced-motion` rule.
