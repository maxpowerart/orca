# Orca, Lore build

An unofficial build of [Orca](https://github.com/stablyai/orca) in which a folder project that is a
[Lore](https://github.com/EpicGames/lore) checkout gets its own copy of the project for every workspace.
Not made, supported or endorsed by the authors of Orca. Orca is MIT licensed, Copyright (c) 2026 Lovecast Inc.

- `lore`: an upstream release plus our commits. All changes live there.
- `lore-build` (this branch): only the workflow that turns a new upstream release into a new build.
- Releases: Windows x64 installers, **unsigned**. Installed builds update themselves from here only.
- Tag `vX.Y.Z` here is upstream's `vX.Y.Z` plus our commits, as one snapshot without upstream's workflows.

## How an update is made

Every six hours `lore-update.yml` looks for a newer stable upstream release. It puts the commits of
`lore` on that release, runs the type check, our tests against a real Lore server, upstream's tests
next to the files we touch, builds the installer, installs and starts it once, and only then publishes.
If anything fails, nothing is published, an issue says what failed, and installed builds stay as they are.

## When our commits do not apply

    git fetch https://github.com/stablyai/orca refs/tags/vNEW:refs/upstream/vNEW
    git rebase --onto refs/upstream/vNEW <the upstream release lore is based on> lore
    # resolve, test, then
    git push --force-with-lease origin lore

Then run the workflow by hand.
