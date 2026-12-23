---
name: Kiro Desk
description: A calm, neutral chat console for long-running kiro agent work, light and dark.
colors:
  canvas-dark: "#212121"
  sidebar-dark: "#171717"
  surface-dark: "#2f2f2f"
  line-dark: "#3a3a3a"
  faint-dark: "#5a5a5a"
  muted-dark: "#9b9b9b"
  text-dark: "#ececec"
  strong-dark: "#ffffff"
  accent-dark: "#5aa2ff"
  accent-deep-dark: "#7db4ff"
  danger-dark: "#ff6b6b"
  warn-dark: "#ffa657"
  caution-dark: "#e8c454"
  success-dark: "#4ade80"
  violet-dark: "#c792ea"
  teal-dark: "#4fd1c5"
  inverse-bg-dark: "#ececec"
  inverse-fg-dark: "#212121"
  on-accent-dark: "#0d0d0d"
  canvas-light: "#ffffff"
  sidebar-light: "#f9f9f9"
  surface-light: "#f4f4f4"
  hover-light: "#efefef"
  line-light: "#e3e3e3"
  faint-light: "#c7c7c7"
  muted-light: "#6b6b6b"
  text-light: "#0d0d0d"
  strong-light: "#000000"
  accent-light: "#0a68e0"
  accent-deep-light: "#0a56b8"
  danger-light: "#c62828"
  warn-light: "#a84e00"
  caution-light: "#8a6100"
  success-light: "#157a3a"
  violet-light: "#8e3fb0"
  teal-light: "#0b7d77"
  inverse-bg-light: "#0d0d0d"
  inverse-fg-light: "#ffffff"
  on-accent-light: "#ffffff"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.3
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.65
  heading:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.3
  subheading:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  h2:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.3
  lead:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.5
  ui:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
  micro:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.4
  code:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  meta:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: "6px"
  md: "10px"
  lg: "14px"
  bubble: "20px"
  xl: "24px"
  2xl: "28px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  header: "52px"
components:
  sidebar-row:
    backgroundColor: "{colors.sidebar-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 8px"
  sidebar-row-active:
    backgroundColor: "{colors.line-dark}"
    textColor: "{colors.strong-dark}"
  chip:
    backgroundColor: "{colors.canvas-dark}"
    textColor: "{colors.muted-dark}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "32px"
    padding: "0 8px"
  composer:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.body}"
    rounded: "{rounded.2xl}"
    padding: "12px 14px 8px"
  bubble-user:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "10px 16px"
  code-card:
    backgroundColor: "{colors.sidebar-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.code}"
    rounded: "{rounded.lg}"
    padding: "12px 14px"
  table:
    backgroundColor: "{colors.canvas-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
  tool-row:
    textColor: "{colors.muted-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.sm}"
    height: "28px"
    padding: "0 8px"
  modal:
    backgroundColor: "{colors.canvas-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.xl}"
    padding: "24px"
  menu:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    padding: "6px"
  button-primary:
    backgroundColor: "{colors.inverse-bg-dark}"
    textColor: "{colors.inverse-fg-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 16px"
  button-primary-light:
    backgroundColor: "{colors.inverse-bg-light}"
    textColor: "{colors.inverse-fg-light}"
  button-secondary:
    backgroundColor: "{colors.canvas-dark}"
    textColor: "{colors.text-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 16px"
  button-danger:
    backgroundColor: "{colors.danger-dark}"
    textColor: "{colors.on-accent-dark}"
    typography: "{typography.ui}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 16px"
  segmented-control:
    backgroundColor: "{colors.canvas-dark}"
    textColor: "{colors.muted-dark}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "2px"
  segmented-option-checked:
    backgroundColor: "{colors.line-dark}"
    textColor: "{colors.strong-dark}"
    width: "76px"
    height: "32px"
---

# Design System: Kiro Desk

## Overview

**Creative North Star: "The Quiet Console"**

Kiro Desk is the place where a long agent task is read, answered and left running. The agent's output is the content: prose at 16px, code, tables, diffs, tool rows. Everything else recedes into neutral grey and a few hairlines. There is no brand colour in the chrome. The one saturated hue, a restrained blue, appears only where it carries meaning: a link, a focus ring, a running state.

The identity is the **Operator's Console**. Calm, ChatGPT-like readability stays as the baseline: a flat sidebar without a hard edge, a floating rounded composer, 36px rows, round inverse send button, calm modals. Identity comes from information design, not colour, through three pillars:

1. **The transcript is a work log.** Mono turn headers (`you · 14:02`, `kiro · <model> · 14:03`), user entries left-aligned as log entries, hairline rules between them.
2. **The workspace is the frame.** A status rail in the 52px chat header states where the agent works — cwd, branch, agent, model, context usage — and each segment opens the matching workspace tab.
3. **Mono is the voice of the machine.** Mono for machine metadata (timestamps, durations, paths, branch names, model ids, tool rows, status words); sans for prose, labels, buttons and headings. No new colours: the neutral palette and the One Accent Rule stay untouched.

It uses the system font stack, so on macOS it is San Francisco, and it follows the operating system between light and dark. Neither theme is the "real" one; both are specified token by token, and a role name means the same thing in each.

The product is used at a desk beside an editor and on a phone over a flaky connection, often for hours. That sets the rules: nothing moves unless the user moved it, nothing changes height, and the contrast of text holds in both themes.

**Key Characteristics:**
- Neutral surfaces in five steps; the accent is rare.
- The primary button is the inverse of the page (near-white on dark, near-black on light), never the accent.
- Rounded forms that grow with importance: 6px rows of a menu, 14px cards, 24px dialogs, 28px composer, pill buttons.
- Depth comes from a one-step change of surface and a hairline, with a shadow only on things that float.
- Fixed sizes everywhere a value can change: no layout shift.
- Mono for machine metadata, sans for prose and controls.

## Colors

A grey scale of eight steps per theme, one blue, and four status hues that are re-tuned per theme for 4.5:1 text. Role names are the CSS custom properties (`--n-abyss` is the canvas, `--n0` the sidebar, and so on); the frontmatter lists dark and light values side by side.

### Neutral (the page)
- **Canvas** (`--n-abyss`: dark #212121, light #ffffff): the chat body and every dialog panel.
- **Sidebar** (`--n0`: #171717, #f9f9f9): the sidebar, file tree aside, code cards, settings cards. Darker than the canvas in dark, a step off white in light.
- **Surface** (`--n1`: #2f2f2f, #f4f4f4): composer, user bubble, menus and dropdowns in dark, search field, project pill.
- **Line** (`--n2`: #3a3a3a, #e3e3e3): borders, dividers, the selected sidebar row, the keyboard-selected row of a list (`--row-selected`).
- **Faint** (`--n3`: #5a5a5a, #c7c7c7): disabled and decorative marks only. Never text.
- **Muted text** (`--n4`: #9b9b9b, #6b6b6b): secondary text, icons, metadata. 4.5:1 on the canvas, surface and sidebar; not on `--n2` (4.1:1), so a selected row uses text one step stronger.
- **Text** (`--n5`: #ececec, #0d0d0d) and **Strong** (`--n6`: #ffffff, #000000): body and headings.
- **Row hover** (`--row-hover`: #2f2f2f, #efefef): the fill under a hovered row or icon button. Light needs its own value because `--n1` is too close to white to be seen.

### Accent and status
- **Frost** (`--frost`: dark #5aa2ff, light #0a68e0): links, the focus ring, the running spinner and a focused field's border. `--frost-deep` (#7db4ff, #0a56b8) is the text-on-tint variant.
- **Danger** (`--aurora-red`: #ff6b6b, #c62828): destructive fill, failure text, the destructive menu item. Text on it uses `--on-danger` (#0d0d0d, #ffffff).
- **Warn, caution, success** (`--aurora-orange`, `--aurora-yellow`, `--aurora-green`): small status words and diff marks only. `--aurora-purple` and `--frost-teal` colour file-type icons.
- **Inverse** (`--inverse-bg` / `--inverse-fg`: #ececec on #212121 in dark, #0d0d0d on #ffffff in light): primary button, send button, selected checkbox.

### Named Rules
**The One Accent Rule.** Blue marks a link, a focus ring or a live state. It never fills a button and never decorates a card.

**The Role-Not-Colour Rule.** Code names a role (`--n4`), never a hex. A new colour is a new token with a value in both themes and a stated contrast.

**The Step-Down Rule.** Text on a selected or hovered row is one step stronger than on a plain one, because `--n4` on `--n2` is 4.1:1.

## Typography

**Font:** the system UI stack (`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif`) for prose and controls, and `ui-monospace, 'SF Mono', Menlo, Consolas, monospace` for code and machine metadata. Nothing is downloaded.

**Font preference:** the UI font family is user-configurable in **Settings → Appearance** (saved in the browser). **System** is the default macOS San Francisco stack above; **Rounded**, **Serif**, and **Mono** are local stacks too, with no web fonts. `data-font` on `<html>` selects `--font-display` and `--font-body`; `--font-mono` stays the mono contract for machine metadata.

### Hierarchy
- **Display** (600, 28px, -0.01em): the token gate title, the draft heading.
- **Headline** (600, 22px / 19px / 17px): Markdown h1 to h3 in a reply, and the Chats page title. Line height 1.3.
- **Heading** (600, 18px): sheet titles and the empty-chat title. **H2** (19px) and **Subheading** (17px) are the Markdown h2 and h3 steps between Headline and Title.
- **Title** (600, 16px): dialog titles, confirm title, h4.
- **Lead** (500, 15px): chat titles in lists, the page's base size, search results, the gate's sub line.
- **Body** (400, 16px, line-height 1.65): the agent's prose and the user's message, capped by the column width (768px or 1120px).
- **UI** (400, 14px, 1.55): sidebar rows, menu items, buttons (600), tables.
- **Label** (500, 13px): chips, helper text.
- **Caption** (12px) and **Micro** (600, 11px): key hints and tags; status words and counts use the mono Meta step. Nothing is smaller.
- **Meta** (500, 12px, 1.4, mono): machine metadata; see the contract below.
- **Code** (400, 13px, 1.55, mono): code cards, inline code, paths in the directory picker.

### Mono typography contract

Mono is the voice of the machine; sans is the voice of prose and controls. The choice is a role, never decoration.

**Mono** — `ui-monospace, 'SF Mono', Menlo, Consolas, monospace` — for machine metadata:
- turn headers: `you · 14:02`, `kiro · <model> · 14:03` (Meta, 12px, 500);
- timestamps and durations, context-usage figures, counts in a status rail;
- paths, file names, branch names, agent ids and model ids;
- tool rows and tool-call metadata (13px, matching Code, height unchanged at 28px);
- status words: `running`, `stopped`, `failed`, `queued`;
- summary KPI figures (counts, credits and durations on Analytics and project home) use the mono family at display size (22px, 600).

**Sans** — the system UI stack — for everything a person reads as language or operates:
- agent replies and user messages, descriptions and helper text (Body, UI, Label);
- headings and dialog titles;
- buttons, chips, tabs, menu items and status-rail labels' text (the label is sans; its value is mono).

The meta step is 12px, line-height 1.4, weight 500 for turn headers and status words and 400 for plain values; content that is itself code uses the Code step. Nothing is set in mono to look technical, and metadata never falls back to sans.

## Layout

One column of readable width inside a flexible pane: `--chat-max` is 768px (Standard) or 1120px (Wide), chosen in the header or in Settings, stored in the browser. The transcript, notice banner, composer, draft screen and Chats page all use it plus a 12px gutter on each side, so they line up at both settings. Below about 800px the setting does nothing and its toggle is hidden.

The spacing rhythm is a 4px grid: 4, 8, 12, 16, 24. The header is 52px, the sidebar 260px (a drawer of up to 320px on a phone; collapsed on desktop it keeps a 48px icon rail), the file tree 300px. Rows are 36px (menus, sidebar, settings tabs), 30px (file tree), 40px (search results), 56px (chats list). Dialogs have a fixed width and, where their content varies, a fixed height with scrolling inside.

Breakpoints are 560px (sheets and the Chats header collapse), 768px (the sidebar becomes a drawer) and 800px (width toggle hides). A pointer that is `coarse` raises controls and rows to a 44px hit area through one static media query.

## Elevation & Depth

Mostly flat and tonal. A surface is told from the page by being one step lighter or darker, plus a 1px hairline in light (`--card-edge`) where the step is too small to see. Only things that float have a shadow.

**Shadow Vocabulary**
- **Card** (`--shadow-card`: `0 4px 14px rgba(0,0,0,.35)` dark, `.10` light): the composer in light mode, small floating cards.
- **Pop** (`--shadow-pop`: `0 12px 32px rgba(0,0,0,.45)` dark, `.16` light): menus, dropdowns, pickers, context popover.
- **Modal** (`--shadow-modal`: `0 24px 60px rgba(0,0,0,.5)` dark, `.22` light): dialogs, sheets, the file preview.
- **Edge** (`--shadow-edge`): the file tree drawer on a phone.
- **Scrim** (`--scrim`: 50% black dark, 30% light) behind dialogs; `--scrim-strong` (60%, 45%) behind the mobile drawer.

### Named Rules
**The Flat-Until-It-Floats Rule.** A shadow means the thing can be dismissed. Cards in the page never get one.

## Shapes

Radius grows with the size and importance of the thing: 6px (`--r-sm`) for rows inside menus and icon buttons, 10px (`--r-md`) for sidebar rows, fields and tables, 14px (`--r-lg`) for cards, code and menus, 20px for the user bubble, 24px (`--r-xl`) for dialogs and the search field, 28px (`--r-2xl`) for the composer and bottom sheets, and a pill for buttons, chips and the send button. Borders are 1px full-box or absent. Icons are SVG at a 1.5 to 2.4 stroke.

### Named Rules
**The No-Side-Stripe Rule.** A card has a full border or none. No coloured left or right edge.

## Components

### Sidebar row
Quiet and dense. 36px high, 10px radius, a 20px icon column and the title at 44px from the edge. Hover fills `--row-hover`; the open chat fills `--n2` with a solid dot and strong text; a ⋮ button fades in at the right with opacity only. A long title fades out over its last 28px instead of ending in an ellipsis. The hollow dot of a row that is not open is `--n4`.

### Chip (agent, model, project)
A 32px pill with no fill until hover or open (`--row-hover`), 13px label, a chevron. It lives in the composer's bottom row and in the draft screen; the project chip is 28px with a 1px `--n2` border.

### Composer
A floating box (`--n1`, 28px radius, 1px `--composer-border`, `--composer-shadow` in light), the width of the chat column. The text area grows; the actions row sits inside. The send button is a 32px round inverse button; stop is a red round one. Focus moves the border to `--frost-deep`.

### User bubble
`--n1`, 20px radius, 10px 16px padding, at most 80% of the column, right-aligned; its actions (edit, branch) are always present, shown by opacity.

### Code card
`--n0` body, 14px radius, a bar with the language and a copy button, 13px mono, 12px 14px padding, horizontal scroll inside the card. Highlighting follows the theme (github-dark, github-light).

### Table
1px `--n2` border, 10px radius, scrolls sideways inside its own box, 14px text, header weight 600.

### Tool row
A 28px line of 13px mono muted text with a chevron and an icon; the live one pulses its opacity (never its size). Expanded, it is a card with the same border and radius as a code card.

### Modal, sheet and menu
Dialogs are `--n-abyss`, 1px `--modal-edge`, `--shadow-modal`, 24px radius, in a `--scrim`. The search palette is 680px wide and 560px tall whatever it shows; its keyboard-selected row is `--row-selected` with an enter icon, hover is `--row-hover`. The confirm dialog is 400px with a 16px title, a 14px muted message and right-aligned buttons. Settings is 860 by 620 with 36px tabs. Sheets hang from a fixed top edge on a desktop and rise from the bottom on a phone. Menus and dropdowns are `--pop-bg` (surface in dark, canvas in light), 14px radius, 36px rows with a 6px radius; the chosen one carries a check icon; the destructive one is `--aurora-red` on a `--danger-tint` hover. A dialog takes focus when it opens, traps Tab, closes on Escape and gives focus back to the control that opened it.

### Button
36px high pills with a 72px minimum width, 14px label at weight 600. **Primary** is the inverse (`--inverse-bg` on `--inverse-fg`), hover lowers opacity. **Secondary** is transparent with a 1px `--n2` border and a `--row-hover` hover. **Danger** is `--aurora-red` with `--on-danger`. **Ghost** is plain text in `--n4`. The inline size (28px) is for rows of actions inside a card. Disabled is 50% opacity; a label swap ("Add" to "Adding…") never changes the size. 44px on a coarse pointer.

### Segmented control
A radiogroup of equal 76px options, 32px high, in a 1px bordered track. The checked option is `--row-selected` with strong text and weight 600; it is not the accent. Arrow keys move and select, only the checked one is in the Tab order.

### Focus
One ring everywhere: 2px solid `--frost`, 2px offset, on `:focus-visible`. A text field may swap it for a 2px `--frost` border (border plus 1px shadow). A dialog panel that takes focus on open has none.

## Do's and Don'ts

### Do:
- **Do** read every colour from a role token (`--n4`, `--frost`, `--inverse-bg`), and add a value to both themes with a stated contrast when a new one is needed.
- **Do** give anything that can change (a label, a count, an error line, a list) a fixed size or a reserved slot, and use opacity or visibility for hover and focus states.
- **Do** keep the primary action neutral: `--inverse-bg` on `--inverse-fg`, 36px, pill.
- **Do** use `--n4` for secondary text and one step stronger (`--n5`) on any `--n2` background.
- **Do** keep dialogs at a fixed width with scrolling inside, anchored to a fixed top edge, and return focus to the opener on close.
- **Do** mark a selected menu or list item with a check icon as well as colour.
- **Do** use SVG icons, one global `prefers-reduced-motion` rule, and a 44px hit area on coarse pointers.
- **Do** keep metadata mono and prose sans: timestamps, durations, paths, branch names, model ids, tool rows and status words in mono; prose, buttons, headings and label text in sans.

### Don't:
- **Don't** let a widget, animation or hover state change height. Layout shift is the unforgivable bug.
- **Don't** draw a coloured edge down one side of a card, a quote or an alert.
- **Don't** fill a button with the accent blue, or use gradient text.
- **Don't** put `--n3` on text, or `--n4` text on `--n2`.
- **Don't** hard-code a hex, `rgba()` or font name in a component rule; theme.css owns them.
- **Don't** override `prefers-reduced-motion` on a single selector, or remove an outline without a border or shadow in its place.
- **Don't** add a dependency or a web font for a visual effect.
- **Don't** set prose in mono or machine metadata in sans.
