---
version: alpha
name: PartyVibeIDE
description: Warm dark, dense, restrained desktop IDE shell for pair-programming and party features. Tokens below describe the default PartyVibe theme; Nord, Dracula, Cursor Dark and Black override the same roles in apps/desktop/src/renderer/src/index.css.
colors:
  bg-canvas: "#111210"
  bg-rail: "#161714"
  bg-elevated: "#1d1f1b"
  bg-hover: "#252822"
  border-hairline: "rgba(243, 241, 234, 0.09)"
  border-strong: "rgba(243, 241, 234, 0.17)"
  text-primary: "#f3f1ea"
  text-secondary: "#a8a69e"
  text-muted: "#7f7d76"
  accent: "#e85d2a"
  accent-hover: "#f26c3a"
  accent-soft: "rgba(232, 93, 42, 0.14)"
  accent-fg: "#ffffff"
  selection-bg: "rgba(232, 93, 42, 0.35)"
  sem-add: "#38c172"
  sem-del: "#e5534b"
  sem-warn: "#d9a036"
typography:
  title:
    fontFamily: Instrument Sans
    fontSize: 16px
    fontWeight: 700
    letterSpacing: -0.03em
  subtitle:
    fontFamily: Instrument Sans
    fontSize: 14px
    fontWeight: 600
  body:
    fontFamily: Instrument Sans
    fontSize: 13px
    fontWeight: 400
  body-sm:
    fontFamily: Instrument Sans
    fontSize: 12px
    fontWeight: 400
  label:
    fontFamily: Instrument Sans
    fontSize: 11px
    fontWeight: 500
  code:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: 400
  code-sm:
    fontFamily: JetBrains Mono
    fontSize: 11px
    fontWeight: 400
rounded:
  sm: 4px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
spacing:
  "0.5": 2px
  "1": 4px
  "1.5": 6px
  "2": 8px
  "2.5": 10px
  "3": 12px
  "4": 16px
  "5": 20px
  "6": 24px
  "8": 32px
motion:
  fast:
    duration: 150ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.22, 1, 0.36, 1)"
  base:
    duration: 200ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.22, 1, 0.36, 1)"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.md}"
    padding: 8px
    height: 28px
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
    textColor: "{colors.accent-fg}"
  button-ghost:
    backgroundColor: "{colors.bg-hover}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: 6px
    height: 28px
  icon-button:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.md}"
    size: 28px
  panel:
    backgroundColor: "{colors.bg-elevated}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
    padding: 12px
  input:
    backgroundColor: "{colors.bg-canvas}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: 8px
    height: 28px
---

# PartyVibeIDE Design System

## Overview

PartyVibeIDE is a dense desktop IDE and a party space in one window. The product UI is a quiet, warm-dark tool surface: Instrument Sans for chrome and copy, JetBrains Mono for code and terminal, one burnt-orange accent, thin hairline borders, flat surfaces and compact spacing. There is no light theme: every theme is dark and only swaps the same semantic token roles (`data-theme="default" | "nord" | "dracula" | "cursor-dark" | "black"`).

**Two registers, never mixed:**

- **Product UI (strict):** sidebar, chat, diffs, terminal, settings, modals, HUD, toolbars. Everything in this document applies without exception.
- **Party zones (expressive exception):** Bingo, Challenge Wheel, soundboard, quick emoji reactions and party game widgets may use emoji and small accent hue sets on purpose. These are the only places where emoji or non-token categorical colors are allowed, and the exception is recorded per file in `scripts/ui-guardrails.config.json`. Do not copy their styling into product UI.

The visual target is a tool like Linear, Raycast or a well-kept terminal: the content is the interface, chrome recedes, nothing glows.

## Colors

All color lives in CSS custom properties declared in `apps/desktop/src/renderer/src/index.css`. Components consume them as Tailwind arbitrary token classes: `bg-[var(--bg-canvas)]`, `text-[var(--text-primary)]`, `border-[var(--border-hairline)]`, or with an opacity modifier like `bg-[var(--bg-elevated)]/90`. Never write an equivalent hex value in a component.

- **Surfaces:** `bg-canvas` is the main window and content background; `bg-rail` is the title bar and docks; `bg-elevated` is popovers, menus, modals and cards; `bg-hover` is hover and selected-row fill.
- **Borders:** `border-hairline` separates regions and rows; `border-strong` outlines inputs, popovers and focused containers. Use a border plus a surface step instead of a heavy shadow.
- **Text:** `text-primary` for content and titles, `text-secondary` for controls and supporting copy, `text-muted` for metadata and placeholders. Body text must stay WCAG AA (4.5:1) on its surface; muted text is for non-essential metadata only.
- **Accent:** exactly one accent per view (`accent`, `accent-hover`, `accent-soft`, `accent-fg`). Accent marks the primary action, current selection, focus ring and live status. It is never used for decoration or large backgrounds.
- **Semantic:** `sem-add`, `sem-del`, `sem-warn` are reserved for real diff and status semantics. They are not decorative palette colors.
- **Code-view tokens:** `diff-*` and `syn-*` variables in `index.css` belong to the diff viewer, syntax highlighting and terminal themes. Do not use them in product chrome.
- **Theme rule:** pick a semantic role, not a hex value. Every theme must keep the same token names and contrast relationships.

## Typography

Instrument Sans (400/500/600/700) is the only UI face; JetBrains Mono (400/500) is only for code, paths, timestamps, counts and terminal output. Both are loaded in `apps/desktop/src/renderer/index.html`; do not add another font family.

- **Titles:** 16px/700/tight tracking for window and page titles (`title`); 14–15px/600 for dialog and section headings (`subtitle`).
- **Body:** 13px/400 is the default control and copy size (`body`); 12px for dense lists, secondary labels and metadata (`body-sm`).
- **Labels:** 11px/500 for tags, table headers and tiny status labels (`label`); never set body copy below 12px. Legacy code contains one-off 10–12.5px sizes; use the scale above for new work.
- **Code/data:** `font-mono-code` at 11–12px with the `tabular` class (`font-variant-numeric: tabular-nums`) for numbers that change (usage, timers, counts).
- **Case and weight:** sentence case in UI labels and buttons. Avoid tracked-out ALL CAPS labels, eyebrow lines above headings and decorative numbering. Keep font weight at 500 or below for feature CSS and body copy; reserve 600–700 for headings and emphasized values.

## Layout & Spacing

The spacing base is 4px (Tailwind's default step: `1` = 4px). The scale in the tokens above is the complete allowed list for new work: 2, 4, 6, 8, 10, 12, 16, 20, 24, 32px.

- **Grouping:** distance communicates ownership. Items inside one group use 4–8px; separate groups use 12–24px; major regions use `border-hairline` and 16–32px padding. When in doubt, increase space between groups rather than adding a container.
- **Density:** this is an IDE, not a marketing page. Target ~28–32px control height (`h-7`/`h-8`), 28–32px list rows, and don't pad every block like a landing-page card.
- **Cards and boxes:** use a container only when it carries a real boundary: a modal, popover, floating HUD, media frame, or a selectable list item. Do not wrap every section, paragraph or toolbar group in its own rounded bordered card. Never nest a card inside a card for decoration; use spacing, a `1px` divider or a surface tint step (`canvas` → `rail` → `elevated`) instead.
- **Alignment:** left-align text and controls to a shared edge. Use a fixed icon slot (e.g. `size-4`/`size-3.5` wrapper) so icon-plus-label rows line up. Long strings truncate with `truncate` or wrap with `text-pretty`; never let one long path push layout.

## Elevation & Depth

Depth is built from surface steps and hairline borders first, shadows last.

- Resting surfaces are flat. Use `border-hairline` + `bg-elevated` for cards/menus; no drop shadows on resting cards.
- Shadows are neutral and allowed only on floating layers: popovers, modals, dragged items (`shadow-lg`/`shadow-2xl` with default neutral color).
- No colored shadows, no `shadow-[0_0_…]` glow halos, no neon rings, no `drop-shadow` on product chrome, no glass panels (`backdrop-blur` + translucent fill) except the dimmed scrim behind a modal/lightbox. A scrim may be `bg-black/60` with at most a `2px` blur.
- No ambient radial gradients, aurora blobs, grid-line backgrounds or decorative textures.

## Shapes

- Radius scale: `rounded` (4px) for chips/small tags, `rounded-md` (6px) for buttons/inputs/menu items, `rounded-lg` (8px) for compact cards and popover items, `rounded-xl` (12px) for modals and large panels, `rounded-full` only for avatars, status dots and pills that are truly circular. Never use `rounded-2xl`/`rounded-3xl` or arbitrary radii above 12px on cards and containers.
- Focus states use a visible `ring` in `--accent` (or `--border-strong`) with `focus-visible`; never remove outlines without a replacement. Interactive elements have at least a 28px visual hit area; icon-only buttons get an `aria-label` and a tooltip when the meaning is not obvious.

## Motion & Micro-interaction

- Motion is functional and short: 150–200ms, `cubic-bezier(0.22, 1, 0.36, 1)` (or Tailwind `ease-out`), animating only `transform` and `opacity`. Never use `transition-all`; name the properties (`transition-colors`, `transition-opacity`, `transition-transform`).
- No entrance animation on every section, no hover scale/bounce on cards, no infinite pulsing decorations. Pulsing is allowed only for real live/recording/stability status. A single loading shimmer/skeleton per loading region is enough.
- `bounce`/elastic easing, `animate-bounce` and marquees are not used in product UI.
- `prefers-reduced-motion` is honored globally in `index.css`; any new keyframe animation must keep working with it.

## Voice & Content Strategy

- Copy says what the control does and what happened: "Save changes", "Run", "Cancel", not marketing filler. Errors state what went wrong and how to fix it; they do not apologize.
- Russian is the primary UI language; keep labels short and consistent across the flow (the button that says "Publish" produces the message "Published").
- No unnecessary secondary labels or descriptions that restate the obvious. Let the layout do the explaining: if a heading and icon already communicate it, do not add a chip, eyebrow, tooltip and helper line.
- No invented metrics, customer counts, testimonials, fake "LIVE"/"SCROLL" cues or decorative step numbers unless they reflect real data.

## Components

There is no separate component library in this repository; shared UI primitives are the `components/*.tsx` files under `apps/desktop/src/renderer/src/components/` plus Tailwind token classes. Reuse before adding:

- **Buttons:** `button-primary` (accent fill, `accent-fg` text, `rounded-md`, 28px height) for the one primary action per view. All toolbar buttons, icon buttons, segmented switches (`role="tablist"`/`role="radiogroup"`), toolbar `<select>` triggers and sidebar list rows are **flat**: transparent background and no border at rest (`text-secondary`), subtle `bg-hover` fill with `text-primary` on hover (still no border), and theme accent (`--accent`) text/icon when selected or active (no card background or border). Preserve a visible `focus-visible` accent ring on every interactive control; separate groups with spacing (`gap-*`) rather than borders. Shared classes live in `apps/desktop/src/renderer/src/utils/flatControls.ts`.
- **Inputs:** canvas background, `border-hairline`, `rounded-md`, 28px height, `focus-visible` ring. Label sits above or inline; placeholder is muted, never the only label.
- **Cards/panels:** used for popovers, modals and floating HUDs only. Flat surface + hairline border, `rounded-xl` max, 12px padding; no nested cards and no card boxes around sidebar groups, worktrees, or toolbar controls by default. An opt-in appearance setting (`sidebarCards`, off by default) may add resting card containers exclusively around Party spaces and Local worktrees while keeping all buttons, tabs, selects, and inner rows flat.
- **Lists/rows:** 28–32px flat rows (transparent at rest, no border), `bg-hover` on hover, theme `--accent` text/icon for the selected item, hairline dividers between major sections, muted metadata right-aligned with `tabular` numbers.
- **Dialogs:** `bg-elevated`, `border-strong`, `rounded-xl`, neutral shadow, dimmed scrim, focus moves inside and returns on close. Destructive actions use `sem-del` only on the confirming control and warning icon.
- **States:** every data surface and control defines hover, focus-visible, active, disabled, loading (skeleton for lists, spinner for page-level), empty state with one next action, and error next to the action that caused it.

## Do's and Don'ts

- **Do** read this file and `apps/desktop/src/renderer/src/index.css` before any UI change. **Don't** hardcode hex/rgb/hsl/oklch colors or use Tailwind palette classes (`bg-blue-500`, `text-amber-300`, `border-emerald-500/50`) in product UI.
- **Do** use `lucide-react` icons at 12–16px (`size-3.5`, `size-4`) with `currentColor` and a consistent stroke. **Don't** use emoji as icons, labels, bullets or status markers in product UI, and don't add a second icon library. The only exceptions are the party zones listed under Overview.
- **Do** use one accent per view and semantic colors only for real state. **Don't** add gradients (backgrounds, text or borders), neon/glow, colored shadows, glass panels, purple-blue "AI" palettes, or a fifth accent hue.
- **Do** keep toolbar buttons, icon buttons, segmented controls, toolbar selects and sidebar list rows flat (transparent at rest, no border, `bg-hover` on hover, `--accent` text/icon when selected, visible `focus-visible` ring). **Don't** wrap toolbar buttons, tabs, selects or sidebar worktrees/spaces in resting bordered card boxes.
- **Do** group with whitespace and hairline dividers; keep cards for real boundaries. **Don't** put a rounded card around every block, nest cards, or use giant radii and heavy shadows.
- **Do** stay on the 4px spacing scale and the type scale above. **Don't** introduce arbitrary one-off `p-[13px]`, `text-[10.5px]` or `gap-[7px]` values in new code; add a token here first if the scale truly needs a new step.
- **Do** animate only the properties you name, for a reason, within 200ms. **Don't** use `transition-all`, bounce/elastic easing, idle bouncing/pulsing decoration or fading-up every section.
- **Do** run `pnpm ui:check` and the `design-review` skill (screenshots at desktop and narrow widths) before claiming a UI change is done. **Don't** add a new UI, icon, animation or styling dependency without an explicit decision recorded here.
- **Do** keep the party widgets' playfulness inside their own files. **Don't** use their emoji/palette treatment as a precedent for product chrome.
