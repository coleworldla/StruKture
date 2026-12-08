# Fork → branch → pull request

How to work on your own copy of StruKture and send a change back. [CONTRIBUTING.md](../CONTRIBUTING.md) has the
setup, the checks and the conventions; this page is the Git side.

## 1. Fork and clone

Press **Fork** on https://github.com/coleworldla/StruKture, then clone your fork and point `upstream` at the
original:

```powershell
git clone https://github.com/<you>/StruKture.git
cd StruKture
git config core.autocrlf false
git remote add upstream https://github.com/coleworldla/StruKture.git
```

`core.autocrlf=false` matters: the build checks the files it bundles against pinned SHA-256 hashes, and
line-ending conversion changes the text ones.

## 2. One branch per change

Start each change from an up-to-date `main`:

```powershell
git fetch upstream
git switch -c fix/deck-viewer-slot upstream/main
```

Name the branch after what it does (`fix/…`, `feat/…`, `docs/…`). Keep a branch to one change: a reviewer can take
a small pull request in one sitting, and an unrelated fix gets its own branch.

To try something risky next to your main work, a Git worktree keeps it in its own folder:

```powershell
git worktree add ..\StruKture-exp -b exp/tempo-detector upstream/main
```

## 3. Commit

Write the test first, then the change. Commit subjects follow `type(area): what changed, in a sentence`:

```powershell
git add <the files you changed, with their tests>
git commit -m "fix(deck-viewer): a slot keeps its deck when the player reconnects"
```

Never commit `dist/`, build folders, audio, video or model weights.

## 4. Check, then push

Run what the pull-request checks run (CONTRIBUTING.md › The checks):

```powershell
cd frontend; npm run typecheck; npx vitest run --retry 2; npm run build; cd ..
cmake --build cpp\build-redesign --target StruKtureApp --config Release -j 8
```

Then push your branch to your fork:

```powershell
git push -u origin fix/deck-viewer-slot
```

## 5. Open the pull request

GitHub offers **Compare & pull request** after the push. Fill in the template: what and why, how you tested it,
and a screenshot for a UI change. The checks run on Windows; a first-time contributor's run starts once a
maintainer approves it. Every pull request asks the maintainer for a review.

While it is open, push more commits to the same branch to answer review comments. If `main` moves on, bring your
branch up to date:

```powershell
git fetch upstream
git rebase upstream/main
git push --force-with-lease
```

`--force-with-lease` is for your own branch on your own fork only.

## 6. Keep your fork's main current

```powershell
git switch main
git fetch upstream
git merge --ff-only upstream/main
git push origin main
```

## Forks that go their own way

You do not have to send anything back: the AGPL-3.0 lets you run, change and share your own StruKture, as long as
you share your changes under the same licence with the people you give it to — or who use its WEB REMOTE or OSC
viewer pages over a network. The plugin folders are MIT. StruKture's maintainer looks at what forks are doing each
week (a scheduled workflow lists forks with new commits), so a good idea in a fork can still find its way back.
