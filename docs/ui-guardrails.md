# UI guardrails

This repository keeps the desktop UI from drifting into overloaded, "AI-looking" slop. Instructions in a skill only steer the model; the files below make the rules persistent and checkable.

## Layers

| Layer | File | What it does |
| --- | --- | --- |
| Design system | `DESIGN.md` | Single source of visual truth: tokens for the default theme (overridden per theme in `index.css`), type scale, spacing, radii, motion, component rules, Do's and Don'ts, party-zone exceptions. Read by every agent before UI work; validated by `@google/design.md lint`. |
| Hard code guardrails | `scripts/ui-guardrails.mjs`, `scripts/ui-guardrails.config.json`, `.ui-guardrails-baseline.json` | Zero-dependency Node scan of `apps/desktop/src/renderer/src` for new emoji, raw palette classes, literal colors, gradients, glow, decorative blur, `transition-all`, oversized radii and foreign icon libraries. |
| Tests | `scripts/ui-guardrails.test.mjs` | Regression tests for the guardrail rules and baseline behavior. |
| Local hook | `.githooks/pre-commit` | Opt-in `pre-commit` hook that runs the guardrails before every commit. Enable once with `pnpm ui:hooks` (`git config core.hooksPath .githooks`). |
| CI | `.github/workflows/ui-guardrails.yml` | Runs guardrails, their tests, `@google/design.md lint`, and the Impeccable slop detector on UI pull requests. |
| Lead visual skill | `.agents/skills/product-ui/SKILL.md` | One product-UI skill for `apps/desktop/src/renderer/src`; keeps landing-page taste skills out of product chrome. |
| Visual review | `.agents/skills/design-review/SKILL.md`, `opencode.json` | Screenshot-based review checklist and verdict; Playwright MCP and Chrome DevTools MCP are enabled in `opencode.json`. |

## Commands

```bash
pnpm ui:check        # guardrails + their tests (fast, no network, no dependencies)
pnpm ui:guardrails   # guardrails only
pnpm ui:hooks        # enable the .githooks/pre-commit hook once per clone
pnpm design:lint     # npx @google/design.md@0.5.0 lint DESIGN.md
pnpm ui:slop         # Impeccable source slop scan (advisories suppressed)
```

The repository has no ESLint/Prettier toolchain today, so the code-level rules are implemented as a zero-dependency Node scanner instead of adding a new lint stack and lockfile churn. The rule ids and semantics map 1:1 to ESLint rules if the project later adopts ESLint; move them there and keep the same rule names.

Full rendered checks require the running app: `npx impeccable detect http://localhost:PORT` or a screenshot pass through the `design-review` skill.

## Rules

| Rule id | Catches | Fix |
| --- | --- | --- |
| `no-emoji` | Any emoji in renderer `.ts`/`.tsx` outside party-zone allowlist files. | Use a `lucide-react` icon (12–16px, `currentColor`) or remove the marker. |
| `no-raw-palette` | Tailwind palette classes such as `bg-blue-500`, `text-amber-300`, `border-emerald-500/50`. | Use semantic tokens: `bg-[var(--bg-elevated)]`, `text-[var(--sem-warn)]`, … |
| `no-literal-color` | `#hex`/`rgb()`/`hsl()`/`oklch()` in Tailwind arbitrary color classes or JSX inline style color properties. | Add the color role to `index.css` and `DESIGN.md`, then use `var(--…)`. |
| `no-gradient` | `bg-gradient*`, `bg-linear*`, `bg-radial*`, `bg-conic*`, `bg-clip-text`. | Flat token surface and solid text. |
| `no-glow-neon` | Colored `shadow-[…]` halos, `drop-shadow*`, text shadows. | Neutral shadows on floating layers only; emphasis via weight, fill or hairline border. |
| `no-decorative-blur` | `backdrop-blur*` outside a full-screen `fixed inset-0` scrim. | Use a solid token surface; scrims behind modals/lightboxes are allowed. |
| `no-transition-all` | `transition-all`. | Name the property: `transition-colors`, `transition-opacity`, `transition-transform`. |
| `no-oversized-radius` | `rounded-2xl`, `rounded-3xl`, arbitrary radii ≥ 16px. | `rounded`, `rounded-md`, `rounded-lg`, `rounded-xl` max. |
| `no-foreign-icon-library` | Imports from `react-icons`, `@heroicons/react`, `@radix-ui/react-icons`, `@tabler/icons-react`, `@phosphor-icons/react`, `@fortawesome/*`, `@iconify/react`, `react-feather`, `feather-icons`, `@mdi/react`. | Import from `lucide-react`. |

## Party zones

Bingo, Challenge Wheel, Prediction and soundboard widgets are intentionally playful. The emoji and categorical accent hues in those files are part of the feature, not slop. They are allowed per file and per rule in `scripts/ui-guardrails.config.json` (`rules.<id>.allowFiles`):

- `no-emoji`: `components/BingoWidget.tsx`, `components/ChallengeWheelWidget.tsx`, `components/AgentTurnBlock.tsx` (quick reactions), `components/ProfileModal.tsx` (sound labels), `services/soundboard.ts`.
- `no-raw-palette`: `components/BingoWidget.tsx`, `components/ChallengeWheelWidget.tsx`, `components/PredictionWidget.tsx`.
- `no-glow-neon`: `components/ChallengeWheelWidget.tsx`.

Never copy this styling into product chrome. To add a new exception: first write the reason into `DESIGN.md` (Do's and Don'ts / party-zone section), then add the file to the narrowest rule allowlist in the same PR.

## Baseline: legacy debt only

The current tree has 21 pre-existing findings tracked per file and rule in `.ui-guardrails-baseline.json` (for example blur on sticky footers, a few raw palette warnings in legacy dialogs, the `↗` glyph in the update banner). They are tolerated only at their current count.

- **New code must have zero findings.** Do not add entries to the baseline to silence new code and do not add `--write-baseline` to CI.
- **Fixing legacy debt:** fix the finding, run `node scripts/ui-guardrails.mjs --write-baseline`, and commit the smaller baseline. The script only writes counts, so review the diff to confirm nothing grew.
- **Deliberate exception:** rule → `DESIGN.md` + `scripts/ui-guardrails.config.json` allowlist with a written reason, in the same PR.

## Measuring a change

A reviewable measurement uses the same five product surfaces before and after the change:

1. Main workspace / agent chat
2. Sidebar and project rail
3. Diff viewer / source control
4. Agent turn block / HUD
5. Settings or profile modal

For each surface, record at 1440×900 and 980×700 (default theme; add one alternate theme if tokens changed):

| Surface | Screenshot (before → after) | `ui:guardrails --json` count (before → after) | Impeccable findings (before → after) | Design review verdict |
| --- | --- | --- | --- | --- |
| Main workspace | | | | |
| Sidebar | | | | |
| Diff viewer | | | | |
| Agent turn / HUD | | | | |
| Settings / modal | | | | |

- `node scripts/ui-guardrails.mjs --json` gives `total`, `legacy`, `newFindings` — use it as the regression metric.
- For a served renderer or a web-facing page, `npx --yes impeccable@4.13.22 detect --no-advisory http://localhost:9222` (or another dev-server URL) and the optional [Design Slop Cop](https://github.com/AdrianKrebs/design-slop-cop) score can be added; both are heuristics, not proof of good design. Source scans with `--no-advisory` are what CI runs: the advisory only lists theme hex values that are not in `DESIGN.md`.
- Record the model and harness used. Anti-slop skills behave differently across models and versions, so re-measure after switching models instead of assuming an old result still holds.
- A clean detector is not a pass on its own: the `design-review` skill's screenshot verdict is still required.

## Why these rules

The visual target is a dense, quiet tool like Linear/Raycast, not a landing page: one warm-dark system, one accent, flat surfaces, hairline borders, lucide icons. The common failure mode of coding agents is an overloaded interface with emoji instead of icons, a different hue for every state, neon/glow, a rounded card around every block and cramped spacing. Because prose instructions alone drift, the rules live in `DESIGN.md` (what), the guardrails (enforced), the CI workflow (gated) and the design review (what pixels actually look like).
