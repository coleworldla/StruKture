# Keyframe reuse — 0.27.0 decision

StruKture 0.27.0 reuses work by writing ordinary editable keys. MOVES, snapshots, templates and MCP generators prepare a candidate, show its cost and diagnostics, then commit its keys and a detached recipe together. Live derived lanes are deferred.

## What ships

| Feature | Stored result | Relationship to its source |
|---|---|---|
| Saved move placement | Keys on matched destination lanes, plus a copied move recipe and placement options | Later library edits cannot change the destination. |
| Snapshot restore | Captured lane/group state in the chosen scope, plus restore provenance | Other lanes stay outside the transaction; a song snapshot deliberately owns its complete captured layout. |
| Template application | Matched or new destination lanes/groups, remapped SONG routes and resolved or pending semantic bindings | Destination identities survive matching; the source's native LightAct IDs never prove a destination match. |
| MCP generator | Final blended keys and the generator recipe/settings | Playback has no dependency on the generator panel's current settings. |
| Route RESPONSE | Frozen scalar shape and normalized output settings on the route | A live output transformation, evaluated after the source; it does not alter lane keys or exported LightAct curves. |

Project library entries and song work travel in a show/package. Device entries remain separate until explicitly copied. Materialized keys continue to play if a library entry is renamed or removed. Recipes describe how the work was made; they are not executable code or live references. Snapshot and recipe retention are bounded, and dropping old provenance leaves the keys themselves intact.

Preparation and comparison are read-only. Applying a move, restore or template is one scoped transaction, including routes, groups, bindings and recipe data that it changes. A whole-set application is one physical undo step reachable from each affected song. Freshness checks prevent an old plan, undo or redo from replacing later work. Estimated native-key cost uses the final candidate lanes, timing, moods, constants and known binding multiplicity/tolerances; unknown cases remain visible and exact export checks remain authoritative.

## Why materialize

| Concern | Materialized keys in 0.27.0 | A future live derived lane |
|---|---|---|
| Editing | Normal selection, cuts, interpolation and undo continue to work. | Needs a clear rule for editing derived output and retaining or breaking the link. |
| Playback | Uses the existing versioned evaluator and stored song data. | Adds dependencies, evaluation order, cycles and missing-source behavior. |
| Portability | A package carries everything needed to play its keys. | Must include or explicitly resolve every linked source and version. |
| Export | Existing LightAct baking/error checks evaluate the same lane playback uses. | Needs a proof for the composed function, or a deliberate materialization boundary before export. |
| Revisions | Each application stays stable until edited or reapplied. | Source changes can update many songs, but need visible impact and reversible propagation. |
| Cost | Key count and approximate native cost are visible before applying. | Compact source data can hide substantial runtime or export work. |

The tradeoff is deliberate: changing a saved move does not automatically update its earlier uses. Reapply a revised move or template where wanted. This keeps a show stable while allowing the library to develop independently.

## RESPONSE and exports

RESPONSE is opt-in live processing: clamp the input, map the stateless input dead zone, apply the frozen shape, invert if chosen, then map to MIN/MAX. An absent or disabled response bypasses exactly. Blackout and panic force zero after processing. OUTGOING records the response and final value used when the packet was sent, rather than consulting the current route later.

The LightAct export binding does not opt into route responses in 0.27.0. Composing even two cubic curves can produce a higher-degree function, and recipes may turn back on themselves. The current cubic error proof cannot simply be reused for that composition. Users who need a shaped exported lane should materialize the desired shape into ordinary keys and preview the export.

## Conditions for a future live-link workflow

Reconsider derived lanes when there is a concrete need for coordinated changes across sources and songs. Such a workflow needs visible dependencies; stable source identities; deterministic behavior when a source is missing; cycle detection; an evaluation order and version; cost reporting; and an explicit **freeze/materialize** action. Export must either prove the composed output within its tolerance or require materialization first. Until those contracts exist, materialized keys remain the recommended show-playback and export path.
