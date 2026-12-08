## What and why

<!-- What this changes, and the problem it solves. For a bug: how to reproduce it. Link the issue if there is one. -->

## How it was tested

<!-- The checks you ran, and what you did in the app. -->

## Screenshots

<!-- For a UI change: before and after, or a short clip. -->

## Checklist

- [ ] `npm run typecheck` and `npx vitest run --retry 2` pass in `frontend/`, and the native build succeeds.
- [ ] New behaviour has tests, written first where possible.
- [ ] `docs/USER_GUIDE.md` is updated when a user would notice the change.
- [ ] Colours are skin tokens (`var(--k-…)`, text `var(--t-…)`), written as they look in DARK.
- [ ] No audio, video, model weights, `dist/` or build folders in the diff.
- [ ] I license this contribution like the folder it changes (AGPL-3.0-or-later, or MIT in the plugin folders).
