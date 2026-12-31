---
name: design-review
description: "Visual and rule-based review of PartyVibeIDE desktop UI changes. Use before claiming any renderer change is done, or when asked to review, audit or polish a screen. Requires real screenshots, not code reading alone."
---

# PartyVibeIDE Design Review

An agent that cannot see its render does not know whether it shipped slop. This skill is the mandatory visual gate before an UI change is called done.

## 0. Run the deterministic checks first

```bash
pnpm ui:check
```

- `ui:guardrails` scans `apps/desktop/src/renderer/src` for new violations of the hard rules in `DESIGN.md`.
- If it fails, fix the findings before taking screenshots. Do not edit the baseline or allowlist to silence new code; deliberate exceptions require a `DESIGN.md` rule and a config entry in the same change.

## 1. Capture real screenshots

The app is Electron + React. Use whatever visual tool the session provides, in this order:

1. **Chrome DevTools MCP** attached to the running Electron window: start the desktop (`pnpm dev:desktop`) with remote debugging enabled (`--remote-debugging-port=9222`, e.g. `pnpm --filter @partyvibe/desktop exec electron-vite dev -- --remote-debugging-port=9222` or the equivalent for the local setup), then connect with `--browserUrl http://127.0.0.1:9222`. Capture the window, not just the DOM.
2. **Playwright MCP** for web surfaces served over HTTP (docs, landing pages, Storybook-like previews).
3. **User-provided screenshots** when no browser tool is available. Ask for: desktop 1440×900 and narrow desktop 980×700 for the changed screen, plus 390×844 for any responsive web surface. Ask for the other theme only when theme tokens changed.

Rules:

- Save or reference each screenshot path/name in the review.
- Capture the default theme (`PartyVibe`); if the change touches tokens/colors, also capture one alternate theme (`nord`/`dracula`/`black`).
- Never claim "looks good" or "verified" without opening the rendered image. Say what was not checked instead.

## 2. Read the image against the checklist

Review like a designer looking at a real app, not a code diff. Check pixel evidence:

- **Content first:** the main task/data dominates; chrome does not compete with it. No marketing hero, giant statistic or decorative banner inside a workspace view.
- **Emoji vs icons:** any emoji in product chrome is a finding (except allowlisted party widgets). Icons belong to one family, one size step, `currentColor`.
- **Color discipline:** one accent per view, two text tiers, semantic colors only for real state. Any neon, glow, gradient, colored shadow, glass panel or raw-palette class is a finding on sight.
- **Spacing and density:** consistent 4px-scale rhythm; groups separated by more space than their contents; no cramped padding or clipped text; rows roughly 28–32px.
- **Containers:** cards only where there is a real boundary; no card around every block; no card-in-card; radii consistent (controls ~6px, dialogs ≤12px).
- **Hierarchy and typography:** clear title → body → metadata; no unnecessary eyebrow/secondary labels; no ALL-CAPS tracked labels; long strings wrap or truncate cleanly.
- **States:** hover/focus-visible/active/disabled, loading (skeleton/spinner), empty state with one next action, error shown near its action; focus is visible and not clipped.
- **Copy:** short, active, no filler; the action name is consistent across button, toast and result.
- **Overflow and layout:** nothing overlaps, clips or pushes layout at 1440×900 and 980×700; scrollbars and long paths behave.

## 3. Report

Return a short Markdown review:

```md
Design review: <screen / change> — PASS | REVISE

Evidence: <screenshot file/name> (1440x900, 980x700, theme)
Checked: <areas actually inspected>

P0 (blocker): <problem> — <file:line> — <what the screenshot shows>
P1 (fix before merge): ...
P2 (polish): ...
Working: <what is good and should stay>

Verdict: PASS | REVISE (fix P0/P1, rerun pnpm ui:check, recapture)
```

- Cite file:line for every code-side finding and the screenshot name for every visual finding.
- Rank by user impact, not by count. No praise padding; no invented findings.
- After fixes, rerun `pnpm ui:check`, recapture the same viewports, and only then update the verdict.

## Measurement (optional, for bigger changes)

See `docs/ui-guardrails.md` → "Measuring a change". Compare guardrail counts and (for web-facing pages) the Design Slop Cop score before/after on the same five surfaces; record the table in the PR description.
