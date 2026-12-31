---
name: product-ui
description: "Lead visual rules for PartyVibeIDE desktop product UI (sidebar, chat, diffs, terminal, modals, settings, HUD). Use for any change in apps/desktop/src/renderer/src. Read DESIGN.md first."
---

# PartyVibeIDE Product UI

This is the one lead visual skill for the product chrome. Do not load other design-taste skills (frontend-design, taste, hallmark, etc.) for `apps/desktop/src/renderer/src`; those are for marketing/web pages and will pull the UI toward a landing-page register.

## Read first

1. `DESIGN.md` — tokens, registers, do's and don'ts.
2. `apps/desktop/src/renderer/src/index.css` — live CSS variables for all five themes (`default`, `nord`, `dracula`, `cursor-dark`, `black`).
3. Existing sibling components in `apps/desktop/src/renderer/src/components/` — reuse their classes and patterns before inventing new ones.

## Two registers

- **Product UI (strict):** everything in the IDE shell. Restraint, density, one accent, flat surfaces, hairline borders, lucide icons.
- **Party zones (expressive exception):** Bingo, Challenge Wheel, soundboard, quick emoji reactions and party game widgets. They may use emoji and small categorical accent sets. Never copy their styling into chrome, and never treat their files as a precedent.

## Workflow

1. **Find the existing pattern.** Search for the closest component and token usage before writing anything. If a shared pattern exists, reuse it. If you must add a new visual idea, add it to `DESIGN.md` first.
2. **Plan in three lines.** Name the surface, the tokens you will use, and the one primary action. If the plan needs a fifth color, a new card or a new icon library, stop and simplify.
3. **Build with tokens only.** Colors: `text-[var(--text-primary)]`, `bg-[var(--bg-elevated)]`, `border-[var(--border-hairline)]`, etc. Sizes and spacing from the `DESIGN.md` scale. Icons from `lucide-react` at 12–16px with `currentColor`.
4. **Check the states.** hover, focus-visible, active, disabled, loading (skeleton for lists, spinner for page load), empty state with one next action, error next to the action.
5. **Run the gates.** `pnpm ui:check` must pass. Then run the `design-review` skill and read real screenshots before claiming the work is done.

## Hard rules (mirrors DESIGN.md; enforced by scripts/ui-guardrails.mjs)

- No emoji as icons, labels, bullets or status markers in product UI. Use a lucide icon or remove the marker.
- One icon family: `lucide-react` only. Icon sizes 12–16px, consistent stroke, `currentColor`.
- One accent per view; semantic colors only for real state. No raw Tailwind palette classes (`bg-blue-500`, `text-amber-300`, …), no hex/rgb/hsl/oklch literals in classes or inline styles, no new color tokens without updating `index.css` and `DESIGN.md`.
- No gradients, gradients on text, neon/glow, colored shadows, `drop-shadow` on chrome, or glass panels. `backdrop-blur` is only for the full-screen scrim of a modal/lightbox.
- No card around every block, no card-in-card, no `rounded-2xl`/`rounded-3xl` on cards. Group with spacing, a hairline divider or a surface step (`canvas` → `rail` → `elevated`).
- No `transition-all`; name the property, keep motion 150–200ms, animate `transform`/`opacity` only. No bounce/elastic easing, no decorative pulsing, no fade-up on every region.
- No unnecessary secondary labels or helper text that restate the heading. Let the layout do the explaining.
- No new UI, icon, animation or styling dependency without an explicit decision in `DESIGN.md`.

## Product-UI defaults for this app

- Dense rows: 28–32px height; controls `h-7`/`h-8`; radii `rounded-md` for controls, `rounded-lg` for small panels, `rounded-xl` for dialogs and popovers.
- Use `bg-[var(--bg-hover)]` for hover/selection, hairline dividers between groups, muted metadata right-aligned with `tabular` numbers.
- Popovers/modals: `bg-[var(--bg-elevated)]`, `border-[var(--border-strong)]`, neutral `shadow-lg`/`shadow-2xl`, focus moves inside and returns on close.
- Destructive actions: `sem-del` only on the confirming control and warning icon, never as decoration.
- Keep party widgets self-contained; shared chrome must not inherit their emoji/palette/animations.

## What to return

- Changed paths.
- Tokens/patterns reused (or the `DESIGN.md` addition if new).
- `pnpm ui:check` result, plus the `design-review` verdict (PASS/REVISE with screenshot references and remaining gaps).
