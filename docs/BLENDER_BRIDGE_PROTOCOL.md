# BLENDER BRIDGE protocol 1 (StruKture 0.72.0)

For anyone who builds or changes the Blender side of the bridge. StruKture Link, the add-on StruKture ships, is in
[`blender/strukture_link`](../blender/strukture_link) (MIT).

The BLENDER BRIDGE speaks **protocol 1 of the UNREAL BRIDGE**, word for word: the same pairing, clock, playhead, lanes,
moods, requests and audio. That protocol is [UNREAL_BRIDGE_PROTOCOL.md](UNREAL_BRIDGE_PROTOCOL.md), and everything in its
sections 3 to 15 holds here. This file says only what is different:

1. the ports, the token file and the beacon (section 1);
2. two lines of its own, `ask` and `answer`: the plugin can press StruKture's buttons (section 2);
3. what the shared messages mean for a Blender scene (section 3).

The two bridges are two servers inside StruKture. Each has its own port, token, connections, TEST LIVE and bakes, and both
run at once. A client of one never sees the other.

## 1. Ports and discovery

| What | UNREAL BRIDGE | BLENDER BRIDGE |
|---|---|---|
| TCP, by default | 47930 | **47980** |
| Beacon, UDP | 47939 | **47989** |
| Token file, in `%APPDATA%\StruKture` and `%LOCALAPPDATA%\StruKture` | `unreal-bridge.json` | **`blender-bridge.json`** |
| Name in the beacon | — | **`"bridge":"blender"`** |
| `welcome.features` | … `openAsset` … | … **`ask`** … (no `openAsset`) |

On StruKture's own computer the plugin reads the token file: with `"running":true` it holds the port and the token, and the
plugin connects to `127.0.0.1`. Nothing is typed. From another computer the plugin has the token once, listens for the beacon
on UDP 47989 and picks the StruKture whose `tokenId` is that token's; a typed address and port work too.

The token still never travels. Both sides prove it with HMAC-SHA256 (section 5 of the UNREAL BRIDGE's protocol).

## 2. `ask` and `answer`

The plugin that drives the panel (`role` `primary`) can ask StruKture for what the panel's own buttons do. StruKture does it
in its own interface, so it shows in the panel, in the LOG and in the undo history, and then answers.

```json
{"v":1,"type":"ask","id":"a7","what":"createLanes","lanes":[{"name":"Lamp › Light › Power [0..1000]","value":0.5}]}
{"v":1,"type":"answer","id":"a7","ok":true,"lanes":[{"id":"kt12","name":"Lamp › Light › Power [0..1000]"}]}
```

`id` is the plugin's own; the answer carries it back. `ok` is false when StruKture refused, with `error`, a sentence to show the
person as it is.

| `what` | Fields | What StruKture does | The answer |
|---|---|---|---|
| `createLanes` | `lanes`: up to 64 of `{name, value}`, `value` 0 to 1 | A KEYFRAMES lane each in the active song, with one key at beat 0 on `value`. All of them are one undo step. A lane that has that name already is answered as it is, not made again. | `lanes`: `{id, name}`, in the order asked |
| `live` | `on`: true or false | TEST LIVE on or off | — |
| `bake` | `replace`: true answers the question an earlier bake raised | Starts BAKE with the panel's settings. The `bakeRequest` follows as its own message. | — : it was started. The report goes the usual way |

Rules:

- A watcher's `ask` is refused with an `error` line, `read-only`, like its other lines.
- At most 16 asks wait at a time; one more is answered `"code":"busy"`.
- An ask StruKture's interface has not answered after 20 seconds is answered `"code":"timeout"`.
- An ask with no `id` or no `what` is answered `"code":"bad-ask"`. A `what` this StruKture does not know is answered with
  `ok:false`, so a newer plugin can say so and go on.
- On a STANDBY computer (BACKUP) every ask is refused: the LIVE computer does it.
- Do not send an ask again because no answer came: it may have been done.

## 3. What the shared messages mean in Blender

**`hello` and the heartbeat.** `project` is the `.blend` file's name (`not saved yet` without one), `level` the scene, `engine`
Blender's version.

**`bindings`.** `target` and `inspect` name a value as **thing › group › property**: the object (or material, world, collection),
the group Blender shows it under, the value. `actor` is the thing, `component` the group.
`Cube › Location Z` has no group. `status` `no-actor` is a lane whose thing is not in this file; `problem` one that is there and
cannot be driven, with `note` saying why (a driver sets it, another lane drives it).

**`inspect`.** An `actor` is a thing of the scene, a `component` one of its groups. Every value in a group is sent
`"ambiguous":true`, so StruKture always writes the group into a lane's name. A value a driver sets has `"keyable":false` and a
`note`. Angles are in degrees, lengths in metres.

**Lane names.** `Thing › Group › Property [lo..hi]` links by itself; `Thing › Property` finds the first one of that name. A link made
in Blender is kept in the `.blend` and wins over the name.

**`bakeRequest`.** The bake goes into the scene that is open, so `assetName` is only a label. `startAt` `song`: the song's start is
frame 1. `startAt` `timecode`: it is the frame TIMECODE OUT labels with the song's TC OFFSET. `tcOffsetSec` counts label seconds
(01:00:00:00 is 3600), and at 29.97 non-drop and 23.976 a label second lasts 1.001 s, so 01:00:00:00 is frame 108,000 and 86,400;
at 29.97 drop-frame it is frame 107,892. Blender's last frame is 1,048,574; a song that would end after it is refused.

**Lanes without keys.** The feed sends `"constant": 0` for them. Only a lane that belongs to a parameter (`group` is not null) plays
its constant; any other lane without keys drives nothing, in TEST LIVE and in the bake.

**Lane ids** (`kt1`) start again in every song. A link made in Blender is kept by song id and lane id, and in another song it is
found by the lane's name.

**`bakeReport`.** `assetPath` is the scene's name, `revision` counts the bakes of that scene. `unrealKeys` is the number of keys
written, whatever the program is called. `code` is one of:

| `code` | When |
|---|---|
| `exists` | A linked value has keyframes that are not simply the last bake of this song. `message` says which; `existing.editedInSequencer` is true when a person made or changed them, and false when the scene holds another song's bake. The same request with `replace: true` and `expect: {assetPath, revision}` writes over them. |
| `no-lanes` | No lane with keys is linked to anything here, or the song has no tempo yet. |
| `stale-lanes` | The baked body the request names never came. |
| `busy` | Blender renders, or another bake runs. |
| `cancelled` | Cancelled, or an undo, another file or the add-on's end stopped it. Nothing was changed. |
| `error` | Anything else, in `message`. |

`maxError` is a share of the lane's range (0 to 1), measured on every frame; the add-on allows 0.001. Beside a jump, a frame may
show either side of it. A lane whose few keys miss that is written with a key on every frame, and `notes` says so. If even that
misses it, the lane's `selfCheck` is `failed` and the report's `passed` is false. A linked lane that could not be baked is in
`skipped` with `why`: no keys, a linked action, an action two objects share.

**Refusals.** After `auth` (a wrong token) the add-on stops until the token changes. After `auth-network` and `version` it tries
again every 15 seconds, because a setting or an update in StruKture ends them; after `auth-wait` it waits as long as it says.

**`openAsset`** is not used: the bake is in Blender's own timeline.

**When the link drops** the add-on holds the pose for 10 seconds and then puts every value back; the UNREAL BRIDGE's plugin holds
until it is told otherwise. When StruKture says goodbye (`bye`) the values go back at once.

## 4. Tests

- `python -m pytest blender/tests`: the add-on's evaluator and connection without Blender, held to StruKture's own answers
  (`scripts/notch/eval3_conformance.json`).
- `python blender/tests/run_in_blender.py`: linking, TEST LIVE, undo, saving and BAKE inside every installed Blender, against a
  pretend StruKture (`fake_strukture.py`).
- `test_unreal_bridge` (C++): the real server with the add-on's own connection (`link_probe.py`), and both bridges side by side.
