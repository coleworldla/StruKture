# StruKture TDFam Operator Family

This folder is the source blueprint for the TouchDesigner-facing `StruKture` operator family.

Implementation standard: read [../../docs/TOUCHDESIGNER_CPP_NODES.md](../../docs/TOUCHDESIGNER_CPP_NODES.md) before adding wrappers around C++ Custom OPs.

TDFam should own the public operator UX:

- TAB menu integration.
- Family and operator manifests.
- Tags, groups, colors, documentation links, and versioning.
- `.tox` shell operators.
- Placement, update, stub, and lifecycle behavior.

Compiled C++ Custom Operators should only be placed inside those `.tox` shells when we need protected runtime logic.

## First Milestone

Build one operator first:

```text
StruKture Sync.tox
  optional input CHOP
  StruKtureSyncCHOP
  null_sync_out
  debug DAT
  custom parameter pages
```

The `.tox` wrapper should expose friendly controls and hide internal wiring. The sensitive beat/bar/phrase pulse logic remains in `StruKtureSyncCHOP`.

## Family Setup

1. Add TDFam's `TDFam_create.tox` to a TouchDesigner project.
2. Set the family name to `StruKture`.
3. Point the family `Opfolder` at `operators`.
4. Ensure manifests.
5. Toggle install.
6. Confirm `StruKture Sync` appears in the TAB menu under the Timing group.

Do not build the full family at once. After Sync is stable, add Projector, Mapper, Event Router, Visualizer, and Config wrappers one at a time.
