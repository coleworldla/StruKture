# StruKture — OSC Plan (single-layer, JUCE-native)

Internal StruKture-to-TouchDesigner lane conversion should use the native C++ node path in [TOUCHDESIGNER_CPP_NODES.md](TOUCHDESIGNER_CPP_NODES.md). This OSC plan is for external transport targets and compatibility.

One layer of OSC, owned by the JUCE bridge. No Node helper, no oscpack
dependency. The HTML UI stays transport-agnostic and routes everything through
the existing `window.__JUCE__` bridge into `juce::OSCSender` /
`juce::OSCReceiver`. In browser-only dev the bridge calls degrade to no-ops
with a toast — the same fallback pattern already used by `pickFile`,
`saveProject`, etc.

## Goal

- Real OSC out of the app within one implementation pass.
- Engine runtime (timecode, BPM, pulses) sent from C++, not JS, on a
  sender-owned thread — no UI-thread dependency for keep-alive cadence.
- UI side (mapper editing, destination management, test buttons) unchanged in
  shape; it gains a single `oscSend()` helper.

## Non-goals

- Building a Node helper / WebSocket bridge. Adding oscpack. Pulling osc.js.
  All three add layers we'd then maintain forever.
- OSC over TCP / OSC 1.1 timetag scheduling — UDP + immediate dispatch is what
  TouchDesigner / Resolume / Unreal / Notch all want.
- A separate "osc service" lifecycle — the JUCE app owns the sockets.

---

## Architecture

```
            ┌───────────────────────────────────────────┐
            │  HTML UI                                  │
            │   - OSC Mapper panel (edit only)          │
            │   - Destination list (host:port, label)   │
            │   - sendOsc(dest, addr, args[])           │
            └───────────────┬───────────────────────────┘
                            │ window.__JUCE__.backend.invoke(…)
                            ▼
            ┌───────────────────────────────────────────┐
            │  JUCE WebBridge (native function table)   │
            │   oscSend / oscBatch / oscOpenReceiver /  │
            │   oscCloseReceiver / oscListSenders       │
            └───────────────┬───────────────────────────┘
                            ▼
            ┌───────────────────────────────────────────┐
            │  OscRouter (C++)                          │
            │   - sender pool keyed by (host,port)      │
            │   - receiver pool keyed by localPort      │
            │   - emits inbound msgs on strukture_osc       │
            └────────┬─────────────────────────┬────────┘
                     ▼                         ▼
              juce::OSCSender           juce::OSCReceiver
               (UDP unicast)             (UDP listener)
                     ▲                         │
                     │                         │ inbound → JS via emitEvent
       Engine runtime threads                  ▼
       (Timecode, BPM, pulses)         strukture_osc {addr, args, src}
       call OscRouter directly
```

The `strukture_osc` event channel reuses the same `WebBrowserComponent::Options::
withEventListener` pattern as `strukture_diag`. JS subscribes once, receives all
inbound OSC.

---

## Bridge surface

All return promises. Errors resolve to `{ error: "..." }`.

| Function | Args | Returns |
|---|---|---|
| `oscSend`         | `(host, port, address, args[])`            | `{ ok: true }` / `{ error }` |
| `oscBatch`        | `[{host, port, address, args}, …]`         | `{ ok: true, sent: N }` |
| `oscOpenReceiver` | `(localPort, label?)`                      | `{ ok: true, port: N }` |
| `oscCloseReceiver`| `(localPort)`                              | `{ ok: true }` |
| `oscListSenders`  | `()`                                       | `[{host, port, msgsSent, lastErrorMs}, …]` |

JS argument types map to OSC types automatically:
- `number` (integer-valued) → `int32`
- `number` (fractional)     → `float32`
- `string`                  → `string`
- `boolean`                 → `T` / `F`
- `null`                    → `Nil`
- `Uint8Array`              → blob
- `{ f: n }` / `{ i: n }`   → `float32` / `int32`, whatever the value (see *Typed arguments*)

A bare number crosses the bridge as JSON, so an exact `0` or `1` is an integer
there and leaves as `int32`. Anything whose receiver expects a float must send
`{ f: n }` — every ROUTING packet does (see *Route argument types*).

`strukture_osc` payload (Phase 4, batched): one event per tick carrying every
message the receivers heard since the last one:

```
{ t, dropped, msgs: [{ src: "host:port", address, args: [...], t }, …] }
```

`t` is the host's `Time::getMillisecondCounterHiRes()` on the batch and on each
message, so the page can keep the spacing of hits inside a batch; `dropped`
counts messages beyond the 4096-per-batch cap. `InboundOscBatch.h` flushes at
60 Hz and sleeps after a second of silence. `engine/oscIn.ts` also still accepts
the older single-message shape.

---

## UI contract

### Model (lives in `ProjectModel.osc`)

```js
ProjectModel.osc = {
  destinations: [
    { id, label, host: '127.0.0.1', port: 7000, enabled: true }
  ],
  receivers:    [
    { id, label, port: 9000, enabled: true }
  ],
  defaultDestId: '',
};
```

Mapper rows already have `target` (address) and `mode`; they gain an optional
`destId` (defaults to `defaultDestId` when blank) so a single map can fan out
to TouchDesigner, Resolume, etc. independently.

### Helpers (UI-side, single file)

```js
function isOscAvailable() { return !!(window.__JUCE__?.backend?.invoke); }

async function sendOsc(destOrId, address, args = []) {
  if (!isOscAvailable()) {
    showToast('OSC needs the desktop build', 'warn');
    return false;
  }
  const dest = typeof destOrId === 'string' ? findOscDest(destOrId) : destOrId;
  if (!dest || !dest.enabled) return false;
  await window.__JUCE__.backend.invoke('oscSend',
    [dest.host, dest.port, address, args]);
  return true;
}
```

The mapper's existing `Test` / `Test All` buttons call `sendOsc(dest, target, [value])`.

### Engine stream address contract

When the native stream is enabled (transport OSC chip or Preferences → OSC →
Engine runtime), `EngineRuntimeOsc` emits to every enabled destination at the
configured interval (default 33 ms):

| Address | Args | Notes |
|---|---|---|
| `<bpmAddress>` (default `/td/bpm`) | float | current BPM |
| `<tcAddress>` (default `/td/tc`) | string | SMPTE timecode, drop-frame uses `;` |
| `<tcAddress>/seconds` | float | real seconds |
| `<tcAddress>/hmsf` | int32 ×4 | hours, minutes, seconds, frames — for CHOP-style consumers that drop string args (e.g. TD OSC In CHOP) |
| `<laneAddressPrefix>/<laneSlug>` (default `/td/anim/...`) | float | per-lane animation fanout; empty prefix disables |

All timecode forms are derived from the same canonical SMPTE string, so they
always agree.

### Where engine output goes

Phase 1 wires `osc_bpm` and `osc_timecode` from JS via `sendOsc` (same channel
as `Test`). Phase 2 moves them to C++: the engine cook loop in
`TimecodeRoutingCHOP` / the JUCE app runtime calls `OscRouter::send(...)` on
its own thread, no UI involvement, target list mirrored from
`ProjectModel.osc.destinations` via a one-shot `oscSyncDestinations` bridge
call whenever the project changes.

---

## Implementation phases

### Phase 1 — JUCE bridge surface (one PR, no JS changes required)

Files:
- `cpp/juce_app/src/OscRouter.{h,cpp}` (new) — sender/receiver pools, listener.
- `cpp/juce_app/src/WebBridge.{h,cpp}` — register the 5 native functions +
  `strukture_osc` event emitter.
- `cpp/juce_app/CMakeLists.txt` — add `juce::juce_osc` to `target_link_libraries`.
- `cpp/juce_app/src/MainComponent.cpp` — wire `OscRouter` + event emit hook.

Verifies with Protokol on `127.0.0.1:7000`: open the JUCE app, in devtools
console run `await window.__JUCE__.backend.invoke('oscSend', ['127.0.0.1', 7000, '/test', [42, 1.5, 'hi']])`. Protokol shows the message.

### Phase 2 — UI mapper sends real OSC

Files (HTML only):
- `strukture-app.html` — add destination editor in
  `Preferences → OSC`; rewrite mapper Test / Test All / per-row run to call
  `sendOsc()`; persist destinations in `ProjectModel.osc`.

### Phase 3 — Engine runtime owned by C++

Files:
- `cpp/core/EngineRuntime.cpp` (new or in TimecodeRouting) — emits BPM and
  timecode at engine cadence via `OscRouter`.
- Bridge call `oscSyncDestinations(destinationsJson)` mirrors the UI list
  into the router whenever the user edits Preferences → OSC.

After Phase 3, JS no longer participates in keep-alive timecode/BPM at all.

### Phase 4 — Inbound (done, 0.17.27)

Inbound OSC is batched natively (`InboundOscBatch.h`, CTest `inbound_osc_batch`)
and consumed by `engine/oscIn.ts`, which feeds the external analyzer plugins in
`engine/analyzers.ts` (docs/PLUGINS.md). The first consumer is the AudioSlice
plugin: Settings › PLUGINS opens a receiver and its lanes become `ext:` routing
sources and REALTIME meters. An "Inbound" monitor tab in ROUTING remains a
possible follow-up; Settings › PLUGINS shows the incoming rate and last address.

---

## Hosts and the resolver (0.17.33)

Settings commits a destination's host on every keystroke and routing sends a
packet per route per frame, so a host typed halfway (`192.168.1`, `lightac`)
reached `OSCSender` as-is. JUCE's `DatagramSocket::write` caches a successful
`getaddrinfo` but retries a failing one on every write, on the calling thread
— the message thread — and a resolver can take seconds per attempt. The app
froze while a host was being typed.

- `OscRouter::isNumericHost` decides which hosts need no lookup (a complete
  IPv4 dotted quad, an IPv6 literal). Every other host is resolved on a
  background thread when its sender is created; the entry is `pending`, then
  `ok` (the sender binds to the numeric result on the next send) or `failed`
  (retried every 30 s). Packets to a pending or failed host are dropped and
  counted; `listSenders` carries the state in `lastError`.
- The page (`engine/oscHost.ts`) never offers an unfinished host to
  `destFor` / the transport senders, and Settings shows what is missing under
  the row.

## Typed arguments (0.17.34)

JUCE's `OSCSender` carries int32 / float32 / string / blob / colour only. Two
additions in `OscRouter`:

- A boolean argument becomes an OSC `T` / `F` type tag (no data bytes). Notch's
  transport commands are typed bool, and a strict receiver may not take int 1.
  `OscRouter::encodeMessage` builds the packet and it goes out through a raw
  `DatagramSocket` on the sender entry; `hasBoolArg` picks the path.
- `{ "f": n }` / `{ "i": n }` type a number explicitly on both paths, so a whole
  number of seconds still reaches `/notch/transport/time` as a float (JSON
  cannot tell 12 from 12.0).

Covered by `test_inbound_osc_batch` (byte layout, padding, big-endian).

## Route argument types — the FLOAT / INT chip (0.18.4)

Until 0.18.4 `collectOutputs()` sent `args: [v]`, so a route at exactly 0
or 1 left as an OSC `int32` and every other value as a `float32`. LightAct's
float-linked parameters drop the ints: a keyframe lane cut to 0 or 1 stayed at
the last in-between value of its ramp (a card stuck half transparent, a block
that would not hide), and show files worked around it by clamping keys to
0.001–0.999. That clamp is no longer needed.

- `Mapping.argType?: 'f' | 'i'` is the route's OSC type, an explicit choice on
  the ROUTING row (FLOAT / INT chip, `setRouteArgType`; OSC routes only). Unset
  reads as `'f'` (`routeArgType`), so every route made before the chip is a
  float route. `serializeProject` writes the field for every route (in
  `strukture.mappings` and the schema-level `mappings[].argType`), and a load
  normalises it: only a saved `'i'` is INT.
- `routeArg(v, type)` builds the argument: FLOAT → `{ f: v }`, INT →
  `{ i: Math.round(v) }` (below 0.5 → 0, from 0.5 → 1). `OscPacket.args` is
  `RouteArg[]` — a bare number cannot be put in a route packet.
- The `/strukture/realtime/*` lanes are always `{ f: v }`. PANIC
  (`zeroPackets`) sends each route a 0 of its own type and the lanes a float 0,
  and now goes through `withMirror` + `noteOutgoing` like every other packet.
  BLACKOUT zeros are typed the same way.
- Transport commands (`transportOut.ts`) keep their own typing — `int 1`
  triggers, `{ f: seconds }` seeks, `T` / `F` for Notch — and are untouched.
- What left is visible with its tag: OSC COMMANDS › OUTGOING
  (`formatOutgoingArgs`, `oscTag` — `f 0.500`, `i 1`, `T`, `s "text"`; a bare
  whole number shows as `i`, which is what `OscRouter` writes for it), ROUTING ›
  MON, the network viewer (`routes[].type` / `realtime[].type` in the snapshot,
  tagged values and transport arguments on the page) and the MCP tool
  `get_routes` (`argType`, `null` for MIDI / DMX). `withMirror` copies the
  packet object, so the mirror carries the same typed argument.

Tests: `routing.test.ts` (a route at exactly 0 and at exactly 1 → `{ f }` → tag
`f`; INT → tag `i`; lanes and PANIC zeros), `oscOutgoing.test.ts` (tagged
format, mirror copies), `project.test.ts` (save / load, older files load as
FLOAT), `mcp.test.ts`, `oscViewer.test.ts`, and `test_inbound_osc_batch` for
the bytes (`{ f: 0 }` / `{ f: 1 }` → `,f`, `{ i: n }` → `,i`).

## Timing in the live stream — TIME and RATE (0.31.0)

Measured by the POPtober TouchDesigner rig before this: route values arrived at ~14 Hz (the 66 ms send interval on the
screen's frame), 45–60 ms AHEAD of the transport position (the values are sampled on the audio *render* clock, which runs
ahead of the speakers by the output latency — `heardPosAt` is what is heard) and 10–200 ms after a play. A receiver could
not tell what song time a value belonged to. Two options per destination (`OscDest`, Settings › OSC & NETWORK, the line
under each destination; MCP `set_destination`), both off by default — a destination with neither sends exactly as before:

- **TIME** (`timestamp`): every send tick to the destination is ONE OSC bundle (timetag 1, "immediately") that starts with

  ```
  /strukture/time  t:f  beat:f  bar:f  playing:i  tick:i  heard:f
  ```

  `t` = the song second the bundle's values were sampled at — the transport position as the send leaves (`now()`; while
  playing it is read again at the send, not at the frame's start), what `get_transport` reports. `beat` = the
  keyframe-lane beat (`secondsToBeat`, what `get_keyframes` uses). `bar` = the bar index from 0 plus how far into it
  (`barPositionAt`, from a downbeat — `gridBarBeatAt`; its fraction is PHASE·BAR). `playing` 1 / 0. `tick` = the destination's own counter, +1 a bundle.
  `heard` = the song second the speakers play at that moment (`heardPosAt`): `t − heard` is the output latency, the lead
  the rig measured — delay what you draw by it to land with the sound. A TIME destination with nothing routed to it still
  gets the stamp every tick (its clock keeps running). Float32 carries `t` to 0.12 ms at 1,000 s.
- **RATE** (`rateHz`, 1–120; 0 = the Send interval): the destination is sent on a timer of its own (2 ms steps, on a
  schedule, so 60 Hz is 60 sends a second on average; a stall restarts from now rather than bursting), not on the screen's
  frame; the frame loop leaves it out. OSC only — MIDI, DMX and the realtime lanes stay on the frame loop.
- The first tick of a stream (a play, capture starting) goes at once; it used to wait out the send interval.

The page marks a TIME tick's packets with one `bundle` number (`stampPackets`); the native `OscRouter::sendBatch` sends a
run of messages with one number to one host:port as one bundle (`sendBundle` / `encodeBundles`). A bundle over 1,400 bytes
(one Ethernet frame's UDP payload) is split, each part starting with the stamp again. Messages with `T` / `F` tags ride in
bundles too (the raw encoder). The MIRROR copy carries the same bundles; OSC COMMANDS › OUTGOING lists `/strukture/time`.
Tests: `routingTiming.test.ts`, CTest `osc_bundle` (decodes what is written and reads real datagrams over 127.0.0.1).

## ALL LEVEL — every-song routes as deep as song routes (0.31.0)

A SONG route's automatic address is `/strukture/<destination>/<song>/<source>`, an ALL route's `/strukture/<destination>/<source>` —
a receiver that strips three levels (TouchDesigner's `osc_rx` in the POPtober rig) read an ALL route wrongly. Each destination
(`OscDest.allLevel`, Settings › OSC & NETWORK, MCP `set_destination {allLevel}`) can name one level that ALL routes to it get in
the song's place: `allLevel: "all"` → `/strukture/TD/all/an_bass`. `autoAddress` reads it through `allLevelFor(target)` (the
destination `destFor` picks); `normalizeAllLevel` takes one level of up to 32 `[a-z0-9_-]` (slashes and case dropped), `''` =
none, the default — so nothing moves until someone sets it. `setDestAllLevel(index, level)` stores it and moves the automatic
addresses of the ALL OSC routes that change (typed addresses, `addrAuto: false`, never move), with one `routing` LOG line.

## A source that is gone, and re-pointing a route (0.19.1)

- `routeSourceMissing(key)` is true when the key names something that is no
  longer there: `kf:<id>` with no such lane in the active song, `sn:<i>` past
  the lane list, `an:<id>` with no such band. `collectOutputs` skips such a
  route entirely — no packet, no MON line, no `routeValues` entry, and the
  network viewer does not list it. It used to read 0 and send it every tick, so
  deleting a routed lane drove the receiver to 0. A source that exists and is
  silent (an analysis curve with no song, a plugin that is off, a lane keyed at
  0) still sends its 0. PANIC (`zeroPackets`) is unchanged: it zeroes every
  enabled route on purpose.
- The route is kept, not removed: undo restores the lane under the same id and
  the route works again. ROUTING marks the row MISSING; `warnRoutesLosingSource`
  writes one LOG line when DEL TRACK / DEL PARAMETER removes a routed lane.
- `setRouteSource(id, source, keepAddr)` is the picker's choice. With an
  automatic address (`addrAuto !== false`) the address is renamed after the new
  source, unless `keepAddr`: then the address stays and `addrAuto` becomes
  `false` — the same state as an address typed by hand, re-armed by ↺
  (`resetMappingAddress`). The picker defaults to keeping it when the current
  source is missing.
- MCP: `get_routes` reports `sourceMissing` (judged for the active song's
  routes) and `addrAuto`; `set_route { id, source?, keepAddress?, on?, addr?,
  argType? }` edits one route — `source` is a key (`kf:<track id>`) or a listed
  name (`KEY·cut_threshold`), and a route of another song needs that song
  active first.
- MCP [0.29.0]: `add_route { source?, target?, addr?, scope?, on?, argType?,
  response? }` is `addMapping(E.songId, spec)` — the + ROUTE function itself,
  so the row is the one + ROUTE makes; `scope: "all"` applies the ALL chip's
  change (`scopedRoute`, shared with `setRouteScope`) before the row is added.
  OSC only. A target no enabled destination is named like falls back as in
  ROUTING, and the result carries a `note` saying so. `remove_route { id }` is
  `removeMapping(id, 'mcp')`, the ✕. Both LOG lines end in `(mcp)`.
- Transport phase sources [0.29.0]: `phase:beat` / `phase:bar` (PHASE·BEAT,
  PHASE·BAR, group `transport phase`) read `gridBeatAt(A, t)` — the BAR / BEAT
  readout's own phase — as a 0–1 ramp per beat and per 4-beat bar; the slug is
  `phase_beat` / `phase_bar`. They follow the transport clock, loops and seeks,
  and read 0 with no analysed song.

## Per-song routes, the network viewer and the Resolume panel (0.17.35)

**Per-song routes.** `Mapping.songId` pins a route to a set-list song;
`routeActive(m, songId)` / `activeMappings()` decide what `collectOutputs`
sends (a pinned route is silent while another song is active), `addMapping()`
pins new routes to `E.songId`, `setRouteScope` is the SONG / ALL chip, and
`routeValues` keeps the last value per route for the viewer. Unpinned routes
(`songId` absent — every project made before 0.17.35) behave as before.

**Network viewer.** `OscViewerServer` (juce_core + juce_events) is a one
request per connection HTTP server on every interface: `GET /` is an embedded
page that polls `GET /snapshot.json` every 300 ms and renders it with a COPY
button per line; `respond(requestHead)` is pure (CTest `osc_viewer_server`
covers the protocol and a real loopback GET). The page publishes the snapshot
through `oscViewerPublish` (`engine/oscViewer.ts` → `viewerSnapshot()`:
active routes with `destFor` host / port and the live value, the last
transport packet per app from `transportOut.lastTransportPackets`, the
realtime lanes when they are published, the enabled destinations). Bridge:
`oscViewerStart([port])` (the next free port up to +9 when the preferred one
is busy), `oscViewerStop`, `oscViewerStatus` → `{ running, port, urls,
machine, hits, error }`. Device prefs `oscViewerOn` / `oscViewerPort`
(default 47420); the installer adds an inbound firewall rule for the exe
under `IsAdminInstallMode` and removes it on uninstall.

**Scope defaults (0.17.36).** `Mapping.songId` has three states — a song id
(SONG), `null` (ALL, the user's choice via `setRouteScope`) and `undefined`
(unset: routes from before 0.17.35, a project's defaults, a route added with
no song). `pinUnsetRoutes(songId)` runs from the `onActiveSong` listener in
`state.ts` (registered by routing.ts; a `var` there, since the registration
happens through an import cycle) and pins every unset route to the song that
becomes active. `routeScope(m)` names the state; `get_routes` reports it.

**OSC COMMANDS panel (0.17.36).** `engine/oscCommands.ts` builds every address
StruKture sends from the stores: routes (all songs, `destFor` host / port),
transport commands per app through `transportOut.transportAddress(a, cmd,
songId)` — per song for PER-SONG apps, `layer` only where the song has a value
— LightAct cue triggers and the realtime lanes, each with a `hint` (what goes
with it) and `on` (sending right now). The panel's SOURCE dropdown
(`useOscCommandsView`, `oscSources`, `sourceMatches`) shows everything, one
transport app (its transport and cues by name, routes by target name or host,
lanes by host) or Resolume Arena's own addresses — the 0.17.35 RESOLUME panel,
which lives on as the `arena` source under the same panel key.

**INCOMING (0.17.37).** The `incoming` source is the receiving side:
`engine/oscIncoming.ts` opens a host receiver on the device pref `oscInPort`
(`openOscReceiver(port, 'incoming:<port>')`, the AudioSlice plugin's path),
subscribes through `onOscIn`, keeps messages whose `src` is that receiver's
label (`fromIncoming`), and folds them into one line per address (`foldIncoming`:
last args, count, first / last time, capped at 500 newest). `netAddresses`
(WebBridge, from `OscViewerServer::localAddresses`) supplies this machine's
IPv4 addresses so the bar can show `address:port` for the other device's OSC
sender. Prefs `oscInOn` / `oscInPort`; `bootOscIncoming` reopens at launch.

**The sender on every message (0.17.38).** JUCE's `OSCReceiver` never says who
sent a message, so `OscRouter` now reads its receivers' datagrams itself:
`OscRouter::RawReceiver` (a thread per open port, `DatagramSocket::read` with
the sender's address and port) decodes each datagram with
`OscRouter::decodePacket` — messages and nested bundles, tags i f s S b T F N I
d h t c r m, strict OSC 1.0 padding, a malformed datagram dropped whole — and
hands the messages to the message thread with one `callAsync` per datagram,
the way JUCE's `MessageLoopCallback` did, so the batch keeps its
threading. `InboundMessage` carries `remoteHost` / `remotePort`,
the batch emits them as `from: "ip:port"`, `OscInMsg.from` reaches the page,
and INCOMING keeps one line per address and sender with a FROM filter
(`filterIncoming`, `incomingHosts`, prefix match on the IP). CTest
`inbound_osc_batch` covers the decoder (round trips through `encodeMessage`, a
bundle, the over-padded packet a sloppy sender produces) and a real loopback
receiver.

**Resolume panel.** `engine/resolume.ts` reads
`http://<host>:<port>/api/v1/composition` through the `httpRequest` bridge
and `walkComposition` turns the tree into addresses: arrays index from 1,
effects by their slugged name, every object with a `valuetype` is one
parameter (`min` / `max` / `options` / `value` kept for the hint), `id` keys
are skipped, and the triggers Arena answers on objects but does not list
(clip `connect` / `select`, layer `select` / `clear`, column `connect`) are
added as `synthetic`. `panels/Resolume.tsx` lists them with COPY, → ROUTE
(`addMappingTo('Resolume Arena', address)` — pinned to the active song, the
source picked in ROUTING afterwards) and COPY ALL.

## Testing

- **Protokol** (free, macOS) for outbound visibility — best dev tool here, no
  argument from me on that.
- **Loopback test fixture**: a unit test in `cpp/tests/test_osc_loopback.cpp`
  opens a receiver on a high port, sends through `OscRouter`, asserts the
  inbound payload matches. Catches regressions on both ends in one pass.

---

## Migration / rollback

There's nothing to migrate from. `osc_bpm` / `osc_timecode` are channel names
already exposed to TD's HTTP poller, but no OSC packets ship today — we're
adding net-new transport. If JUCE's OSC stack ever becomes a problem, the
bridge surface is small enough (5 functions) that swapping `juce::OSCSender`
for `oscpack` underneath is a contained change. The UI doesn't move.

---

## What I'd build first if you say go

Phase 1 only — `OscRouter` + 5 bridge functions + Protokol verification — no
HTML edits. That gets working OSC into the C++ side without touching the UI,
and proves the architecture before the UI gets reshaped. If Phase 1 lands
clean, Phase 2 is a single HTML pass.
