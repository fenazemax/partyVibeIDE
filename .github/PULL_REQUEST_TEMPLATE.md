## What changed

<!-- One purpose per PR. For bug fixes: the root cause in one sentence. -->

## Verification

- [ ] Bug fix: reproduced with a failing test first; red/green proof in the description
- [ ] Feature / behavior change: old behavior checklist verified (see `feature-verification` skill)
- [ ] `pnpm test:affected` or full `pnpm test` run — results pasted below
- [ ] `pnpm lint:ts` and `pnpm typecheck` pass
- [ ] No tests deleted, skipped, weakened or rewritten without an explanation below
- [ ] `pnpm test:map` run if a test file was added or removed
- [ ] UI changes: `pnpm ui:check` and `design-review` screenshots (1440x900, 980x700)
- [ ] `pnpm test:mutation` run if `diffTree.ts` or `commitGraph.ts` changed

```text
# paste command outputs here
```

## Notes / unverified gaps

<!-- Anything not checked, known legacy suppressions touched, follow-ups. -->
