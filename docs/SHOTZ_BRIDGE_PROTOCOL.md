# SHOTZ BRIDGE protocol 1

Draft 2, 2026-11-02 (after review; see the Review notes at the end). The contract between StruKture's SHOTZ BRIDGE
(the server, `ShotzBridgeServer`) and SHOTZ's StruKture bridge client. Both apps implement exactly this file.

- The master copy is in the SHOTZ repo: `docs/handoff/strukture/shotz-bridge-protocol.md`. StruKture keeps a verbatim
  copy as `docs/SHOTZ_BRIDGE_PROTOCOL.md`. The two copies stay byte-identical: a change is made in both, in the same
  words, with a line in Appendix B.
- Written against StruKture 0.49.1 at `9bd820e3`. `S:<path>:<lines>` means that file of the StruKture repo at that
  commit. `SHOTZ:<path>` means a file of the SHOTZ repo.
- Sections 3 to 19 are normative. Sections 1, 2 and 20, the appendices and the Review notes explain. In the examples,
  tokens, ids, hashes and times are illustrative, except the test vectors of section 5 and the pairing lines of
  Appendix A, which are exact.
- Modelled on UNREAL BRIDGE protocol 1 (`S:docs/UNREAL_BRIDGE_PROTOCOL.md`). Where this file says "as the UNREAL BRIDGE",
  it means that file's rule, and this file wins where the two differ. The UNREAL BRIDGE itself does not change.

| | |
|---|---|
| 1–2 | At a glance · Words |
| 3–8 | Ports and discovery · Framing · Pairing · Connections and the feeder · Clock sync · Transport or mirror: the role rule |
| 9–12 | transport · mirror, show, info, feed · SHOTZ → StruKture · Send order, rates and limits |
| 13–16 | BACKUP STRUKTURE · Client rules · Errors and closing · StruKture's LOG |
| 17–20 | Security · The fake client and the golden session · Versioning · Safety (informative) |
| A–B | The golden example session · Changes |
| — | Review notes |

## 1. At a glance

```
 StruKture computer (the only one, or one of a BACKUP pair)          SHOTZ computer (or the same computer)
 +---------------------------------------------------+               +------------------------------------------+
 | StruKture                                         |               | SHOTZ                                    |
 |                                                   |               |                                          |
 | SHOTZ BRIDGE, TCP 47970                           |<-- connect ---| StruKture bridge client                  |
 |   listens (127.0.0.1 by default); never           |    and pair   |   hello > challenge > proof > welcome    |
 |   connects out                                    |               |                                          |
 |   transport: 20 Hz and at once on every change    |-- newline --->|   follows ONE computer: role live,       |
 |     heard position, exact rate, song id + sha256, |   JSON, both  |   highest epoch; a new computer, epoch   |
 |     BACKUP role and epoch                         |<-- ways ------|   or connection is a locate              |
 |   role, show, info, feed, time replies            |               |   time pings; heartbeat hello 1 a second |
 |                                                   |               |   status: program, preview, cuts, next   |
 | status --> OscRouter::deliverInbound              |               |                                          |
 |   --> the strukture_osc batch --> SHOTZ plugin    |               |                                          |
 |   (ext:shotz.* lanes); never a BACKUP witness     |               |                                          |
 +---------------------------------------------------+               +------------------------------------------+

 BACKUP STRUKTURE: each computer runs its own bridge; SHOTZ dials and pairs with both. A computer whose outputs are held
 (boot, ambiguous, STANDBY) sends `mirror` lines, never `transport` lines. A computer switched on LIVE says it claims no
 term (`claimsTerm:false`) until its next BACKUP role change; SHOTZ never prefers it to a LIVE computer that claims one.
```

- **Protocol 1.** TCP, newline-delimited JSON, both directions on one socket. No UDP in protocol 1.
- **StruKture listens, SHOTZ connects.** StruKture never connects out.
- **StruKture → SHOTZ:** `transport` (the heard playhead), `mirror` (what a held computer shows), `role`, `show`,
  `info`, `feed`, `time` replies, `error`, `bye`.
- **SHOTZ → StruKture:** `hello` (pairing, then a heartbeat), `time`, `status` (SHOTZ's state and camera cuts, for the
  SHOTZ analyzer plugin), `bye`.
- **Protocol 1 never moves StruKture.** No message changes StruKture's playhead, song, set list, lanes, keyframes or
  settings. StruKture reports; SHOTZ reports back; neither drives the other's transport.
- **Off by default, per computer.** StruKture runs exactly the same with the bridge off, or with SHOTZ absent, closed or
  misbehaving.
- **A sibling of the UNREAL BRIDGE**, not a part of it: its own server, port, token and HMAC domain. UNREAL BRIDGE
  protocol 1, its files and its golden sessions do not change.

## 2. Words

- **Heard position:** the song position coming out of StruKture's music output at a given moment. StruKture's
  timecode outputs (MTC, Art-Net, LTC) run at the heard position plus the Timecode lead; the bridge carries the heard
  position with no lead.
- **monoSec:** StruKture's steady clock in seconds (`std::chrono::steady_clock`, arbitrary origin, never jumps). It is
  the clock BACKUP and the UNREAL BRIDGE use (`S:cpp/juce_app/src/backup/BackupTypes.h:66-70`,
  `S:cpp/juce_app/src/UnrealBridgeServer.cpp:201`).
- **Role** (BACKUP STRUKTURE): `off` (BACKUP is off), `boot`, `ambiguous`, `standby`, `live`
  (`S:cpp/juce_app/src/backup/BackupTypes.h:26`, `:75-85`). BACKUP also has `listen` (a first switch-on, 3 s, outputs
  as they are), but it makes no role change for it, so the bridge never reports it (section 8 rule 7). **Epoch:**
  BACKUP's term counter; MAIN odd, BACKUP even; a newer term fences an older one (`S:docs/BACKUP_PROTOCOL.md:36`,
  `:187-200`; `S:cpp/juce_app/src/backup/BackupTypes.h:60-64`). A computer switched on LIVE **claims no term**: its
  stored epoch fences nobody (`S:docs/BACKUP_PROTOCOL.md:199`, `:290`). **Held:** this computer's outputs are held by
  its OutputGate (boot, ambiguous and STANDBY; `S:cpp/juce_app/src/backup/OutputGate.h:39`).
- **Serves:** what a connection receives as its playhead: `transport` or `mirror` (section 8).
- **Feeder:** the one paired connection whose `status` lines StruKture delivers to its SHOTZ plugin (section 6).
- **Stream:** in SHOTZ, the continuous source a clock reading belongs to. A new stream is a fresh fit and a locate
  (SHOTZ's stream rule, `SHOTZ:src/core/live/transport.ts`, header "The stream rule").
- **Locate:** SHOTZ jumps its transport to the new position; cues between the old and the new position are planned,
  not fired.

## 3. Ports and discovery

| What | Value |
|---|---|
| Bridge | **TCP 47970** by default, configurable 1024–65535 in Settings › SHOTZ BRIDGE. No port walk. |
| Beacon | **None in protocol 1.** UDP 47979 is reserved for one; it is refused as a bridge port. |
| Network | **THIS COMPUTER ONLY** (127.0.0.1) by default; or one chosen adapter; or ALL ADAPTERS. The bridge always listens on 127.0.0.1 as well, whatever is chosen. |

**Refused bridge ports.** StruKture refuses these in Settings and again when the bridge starts (`port <n> not taken:
<why>`). The bridge is TCP, so only the TCP entries can really collide; the UDP ones are refused too, for consistency
with `unrealPortProblem`'s conservative list:
- every port `unrealPortProblem` refuses (`S:frontend/src/engine/unrealProtocol.ts:65-83`): MCP 47410–47419, NETWORK
  VIEWER 47420–47429, WEB REMOTE 47440–47449, NOTCH BRIDGE 47910, 47939, TouchDesigner link 47940, BACKUP 47950 and 47959, 8000, 30010, 30020,
  41000–41003, 6454, 50000–50002, 12523, 51337, 8722;
- the UNREAL BRIDGE's 47930 and the port it is set to; the BACKUP pair as it is set;
- the MCP port and the NETWORK VIEWER port as they are set, when set outside their default ranges (both TCP;
  `S:frontend/src/persist/prefs.ts:291`, `:297`);
- 47979 (reserved);
- OSC INCOMING's 9010 (UDP; `S:frontend/src/persist/prefs.ts:299`) and the port it is set to;
- ports SHOTZ uses, because SHOTZ may run on the same computer: its TCP listeners 7420–7430 (the operator server: 7420
  and the next 10 when taken) and 31004 (Panasonic camera notifications); UDP 9110 (SHOTZ's input for StruKture's TIME
  stream) and UDP 9120 (not SHOTZ's: the port StruKture's own SHOTZ plugin listens on for SHOTZ's status).
- A SHOTZ BRIDGE port moved off 47970 is checked only on the SHOTZ BRIDGE's side. The other tabs refuse 47970 and 47979
  (the one line added to `unrealPortProblem`), not a moved port: if another service is later set to it, whichever
  starts second fails with "port in use", and its LOG line says so.

**The discovery file** `shotz-bridge.json`, in `%APPDATA%\StruKture\` and `%LOCALAPPDATA%\StruKture\`, beside
`unreal-bridge.json` (`S:cpp/juce_app/src/WebBridge.cpp:65-75`):

```json
{"v":1,"app":"StruKture","token":"TEST-2345-6789-ABCD-EFGH","tokenId":"ac9544bf","created":"2026-11-02T14:03:11.000Z","running":true,"port":47970,"interface":"127.0.0.1","addresses":["127.0.0.1"],"computerId":"3f1c9a2e7b5d4c60","version":"0.50.0","build":"173"}
```

- `computerId`: 16 lowercase hex, made once per user account on this computer and kept in this file. It names the
  computer in every stream.
- Same trust as `unreal-bridge.json`: anyone who can read the user's profile can read the token.
- `running` is true while the bridge listens (`port` is 0 when it does not). After a crash the file can still say
  `running:true`: the connection to 127.0.0.1 then fails, and SHOTZ says so.
- `created` is UTC, `YYYY-MM-DDTHH:MM:SS.mmmZ`. SHOTZ never writes this file. `mcp.json` is unchanged.

**How SHOTZ finds StruKture:**
1. **On the same computer:** read `shotz-bridge.json`, connect to `127.0.0.1:<port>` with its token. No setup.
2. **From another computer:** a typed `host:port` and a pasted token. With BACKUP, both computers' addresses.
There is no beacon. The bridge picks nothing by itself.

## 4. Framing

- One JSON **object** per line, UTF-8, ending in `\n`. A trailing `\r` is stripped; empty lines are ignored; no BOM; no
  raw newline inside a line. Decode a line from its bytes once it is complete, never per read chunk.
- Every message has `"v":1` and `"type"`. Unknown fields and unknown types are ignored by both sides.
- **Strict JSON in valid UTF-8**, exactly as the UNREAL BRIDGE (`S:docs/UNREAL_BRIDGE_PROTOCOL.md:94-120`;
  `S:cpp/juce_app/src/net/SocketIo.h:42-104`): one JSON object (RFC 8259), valid UTF-8, nested at most **32** deep,
  checked byte by byte before parsing. A line that fails is `error bad-json`: fatal before pairing; after pairing it is
  counted, and the 5th in a row is fatal.
- **SHOTZ → StruKture line sizes:**
  - before pairing (hello #1 and #2): at most **64 KiB**; over it, `error too-big` (fatal);
  - after pairing, the hard limit is **1 MiB**; over it, `error too-big` (fatal);
  - after pairing, a complete line over **64 KiB** (`welcome.maxLineBytes`) is dropped and counted. It is not fatal and
    does not count toward the 5 bad lines in a row; StruKture sends `error over-cap` (not fatal) at most once a minute
    per connection. SHOTZ splits its status so every line stays under 32 KiB.
- **StruKture → SHOTZ line sizes:** every line is at most **256 KiB**.
- **Numbers** StruKture writes in `transport` and `mirror` are fixed notation, never `e+`: `monoSec`, `sentMono`,
  `wallSec`, `durationSec` with 6 decimals; `positionSec`, `loop.a`, `loop.b` with 9; `rate` with 9, trailing zeros
  trimmed. A non-finite value is written as 0. Every other number is an ordinary JSON number.
- **Times** are seconds unless the field name ends in `Ms`. `monoSec`, `sentMono`, `rxMono`, `txMono`, `atMono`: StruKture's
  steady clock. `wallSec`, `rxWall`, `txWall`: Unix time, information only. Positions are song-local seconds; a TC offset
  never enters them (it rides in `show`).
- **TCP_NODELAY** on every connection, both ends. A time reply or a pause line must never wait for Nagle.
- **Order** is kept per kind (section 12). A new `session` in `welcome` means StruKture or its bridge restarted: reset
  everything held from the old one.
- **Never half-close.** Send `bye`, then close the socket.

## 5. Pairing: the token and the challenge

**The token** is the SHOTZ BRIDGE's own, separate from the UNREAL BRIDGE's and from BACKUP's. Each computer has its own,
kept in `shotz-bridge.json` across launches.
- 20 characters of the Crockford alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (100 bits from the OS random source), shown
  as `XXXX-XXXX-XXXX-XXXX-XXXX`.
- **Normalised form:** upper-cased; `-`, space and `_` removed; `O`→`0`, `I`→`1`, `L`→`1`; then exactly 20 characters of
  the alphabet. **K** = the ASCII bytes of the normalised form, the HMAC key. (The same rules as the UNREAL BRIDGE,
  `S:docs/UNREAL_BRIDGE_PROTOCOL.md:132-139`.)
- The domain is **`strukture-shotz-1|`**:
  - `tokenId` = the first 8 lowercase hex of `HMAC-SHA256(K, "strukture-shotz-1|id")`;
  - `proof` = hex `HMAC-SHA256(K, "strukture-shotz-1|client|" + clientId + "|" + nonce + "|" + clientNonce)`;
  - `serverProof` = hex `HMAC-SHA256(K, "strukture-shotz-1|server|" + clientNonce + "|" + nonce)`.
  The same token gives different ids and proofs here, in the UNREAL BRIDGE (`strukture-bridge-1|`) and in BACKUP
  (`strukture-backup-1|`): the domains never meet.
- The token **never travels**: not in a hello, the LOG, any MCP answer or any line.
- **NEW TOKEN** makes a new one and closes every SHOTZ connection (`bye token-changed`). **SET TOKEN** sets one by hand:
  the way to give both computers of a BACKUP pair the same token. **COPY** and **SHOW** in Settings lift every lockout.

**The handshake** (as the UNREAL BRIDGE, `S:docs/UNREAL_BRIDGE_PROTOCOL.md:141-167`; StruKture sends nothing before it
but `auth-challenge` and at most one fatal auth error):

1. SHOTZ → hello #1: `{"v":1,"type":"hello","clientId":"<id>","tokenId":"<8 hex>","clientNonce":"<16 hex>","app":"SHOTZ","version":"0.11.0","host":"FOH-SHOTZ","fake":false,"feed":true}`.
   - `clientId`: stable per SHOTZ install (a GUID it keeps), printable, at most 200 characters. StruKture signs the
     clientId it keeps: control characters stripped, cut to 200, trimmed.
   - `clientNonce`: 16 lowercase hex, fresh per connection.
   - `fake` and `feed` are read from the pairing hellos only (section 6).
2. StruKture:
   - `tokenId` is not this computer's, or the first line is not a hello → `error auth` (fatal, `retry:false`) and close;
   - else → `{"v":1,"type":"error","code":"auth-challenge","nonce":"<16 hex>","fatal":false}`, a fresh nonce.
3. SHOTZ → hello #2: the same `clientId`, `tokenId` and `clientNonce`, plus `proof` (64 lowercase hex) and **`t0`**
   (required: SHOTZ's clock now, section 7), and the same `app`, `version`, `host`, `fake`, `feed`.
4. StruKture, checks in this order: a wrong proof → `error auth` (fatal, `retry:false`); `v` ≠ 1 → `error version`
   (fatal); a paired connection with the same `clientId` → it is replaced (section 6), whatever the count; 4 other
   connections paired already → `error busy` (fatal); otherwise `welcome` with `serverProof`, then, in this order:
   `role`, `show`, `info`, and one `transport` (reason `connect`) or one `mirror` (section 8).
5. **SHOTZ checks `serverProof` before it applies anything.** A mismatch means this is not the StruKture that holds its
   token: close, apply nothing, tell the operator.

**welcome** (Appendix A has a full one): `protocol` (1), `app`, `version`, `build`, `host`, `project`, `session` (8 hex,
new every time the bridge starts), `connection` (1, 2, … within a session), `computerId` (section 3), `feeder` (section
6), `transportHz` (20), `maxLineBytes` (65536), `features` (section 19), `serverProof`, and the clock stamps `t0`,
`rxMono`, `rxWall`, `txMono`, `txWall` (section 7).

**Deadlines:** hello #1 within 2 s of connecting, hello #2 within 2 s of the challenge, 4 s in all → `error
auth-timeout` (fatal). Comparisons are constant-time. Between the challenge and hello #2, a line that is not a `hello`
carrying `proof` is ignored and is no strike.

**Refusing strangers** (as the UNREAL BRIDGE, `S:docs/UNREAL_BRIDGE_PROTOCOL.md:176-186`):
- **Lockout** per peer address: 5 distinct failed `tokenId`s or failed proofs within 60 s → `error auth-wait`
  `{"fatal":true,"retryAfterSec":60}` for 60 s, even with the right token. A stale token retried over and over counts
  once. **On loopback** (127.0.0.0/8) the lockout is kept per address and `clientId`: a local tool with a wrong token
  never locks out another program on this computer. (A program running as this user can read the token file anyway,
  section 3, and a 100-bit token cannot be guessed; on loopback the lockout mainly cuts LOG noise.)
- **Pending** (unpaired) connections: at most 2 per address and 16 in all; a connection beyond that closes the oldest
  pending one.
- **Network rule:** a peer must be on the subnet of the interface it arrived on (loopback always qualifies), unless
  "Allow routed computers" is ticked → else `error auth-network` (fatal). Unticking it closes every connection the rule
  now refuses.

**Test vectors** (computed with Python's `hmac`; the same code reproduces the UNREAL BRIDGE's `260fd394`, `4675d557…` and
`f35450ae…` of `S:docs/UNREAL_BRIDGE_PROTOCOL.md:330-346`, and BACKUP's `109fa534`). StruKture's C++ and the fake must
reproduce them:

| What | Input | Expected |
|---|---|---|
| K | token `TEST-2345-6789-ABCD-EFGH` | `TEST23456789ABCDEFGH` |
| tokenId | K | `ac9544bf` |
| proof | K, clientId `fake-test`, nonce `9f1c2a7e5b3d4c60`, clientNonce `0a1b2c3d4e5f6071` | `4891667be4392b39239002d53a9c8af049ce297f25a8d10f1730251a5442e5c6` |
| serverProof | K, clientNonce `0a1b2c3d4e5f6071`, nonce `9f1c2a7e5b3d4c60` | `32f62db48c305fcfffc16ba09227959853e3b87faea8de85760a741642f0c021` |
| a wrong proof (the two nonces swapped; refused with `auth`) | K, clientId `fake-test`, nonce `0a1b2c3d4e5f6071`, clientNonce `9f1c2a7e5b3d4c60` | `062345939388d96bdb5443c57f2aef7814b6c0f0f787665f935afb22a737e8b9` |
| tokenId of a second real token (the golden `wrong-token`) | token `7K3Q-9XWM-2PDA-H4TN-ZB8R` | `ea4e72e1` |
| UNREAL BRIDGE id of the same K (must differ) | K, `strukture-bridge-1|id` | `260fd394` |

## 6. Connections and the feeder

- At most **4** paired connections per computer. A 5th gets `error busy` (fatal), but a pairing whose `clientId`
  matches a paired connection is checked first and is never busy (section 5 step 4).
- The same `clientId` pairing again **replaces** its old connection at once: the old one gets `bye replaced` and is
  closed; the new one takes its place with no promotion in between (rule 4 below).
- `fake:true` marks a test client (the fake, section 18). StruKture labels it TEST CLIENT.
- Every paired connection receives the same StruKture → SHOTZ lines.
- `clientId` is per SHOTZ install: SHOTZ keeps it in its own machine settings, never in a show file or in settings that
  are copied between computers. Two installs with one `clientId` would replace each other on every reconnect.

**The feeder.** Exactly one connection at a time, or none, is the feeder: StruKture delivers its `status` lines to the
SHOTZ plugin. The feed belongs to a `clientId`, not to a socket. The rules, in order:
1. A connection asks to feed with `feed:true` in its pairing hello. Without it, it only watches and never feeds.
2. No feeder yet: a real client (`fake:false`) that asks becomes the feeder. A fake that asks becomes the feeder only
   while no real client that asked is paired; a real client that asks later takes the feed from a fake (reason
   `displaced` to the fake).
3. A feeder exists and another real client asks: it watches, unless it sends `takeFeed:true` in any hello. The press is
   the rising edge (its previous hello said false or left it out): it becomes the feeder, and the old feeder gets
   `feed` with `feeder:false`, reason `taken`. Send `takeFeed:true` in one hello per press, then false again. A fake's
   `takeFeed` never takes the feed from a real client: it is ignored (one LOG line); between fakes it works.
4. **A replacing connection** (same `clientId`) that asks to feed inherits the feed of the connection it replaces, at
   once; `welcome.feeder` says so and no `feed` line is sent to anyone. One that does not ask to feed leaves the feed,
   as rule 5.
5. The feeder leaves (closed, silent, slow; not replaced): the oldest real connection that asked to feed is promoted
   (`feed`, reason `promoted`); if none, the oldest fake that asked; else there is no feeder.
6. **Reclaim:** when a feeder left (rule 5, not taken by rule 3) and its `clientId` pairs again within **20 s**
   (`feedReclaimSec`) asking to feed, it takes the feed back from the connection promoted meanwhile (`feed` reason
   `reclaimed` to both; `by` names the host). So a network blip of the SHOTZ that cuts never leaves the plugin
   following another SHOTZ.
7. A `status` line from a connection that is not the feeder is dropped and counted; it gets `error not-feeder` (not
   fatal) once per connection.

The feeder is shown in Settings › SHOTZ BRIDGE and named in the LOG. Every computer of a BACKUP pair has its own feeder.

## 7. Clock sync

As the UNREAL BRIDGE (`S:docs/UNREAL_BRIDGE_PROTOCOL.md:428-449`):

```json
{"v":1,"type":"time","id":17,"t0":5123.456789}
{"v":1,"type":"time","id":17,"t0":5123.456789,"rxMono":91234.567891,"rxWall":1792500000.123456,"txMono":91234.567902,"txWall":1792500000.123467}
```
- SHOTZ sends 8 `time` pings 100 ms apart after `welcome`, then one a second. StruKture answers at most 50 a second per
  connection; a ping over that is dropped unanswered (never a bad line). `rx*` is stamped when the line was read; `tx*`
  is stamped as the reply enters the socket; replies go out ahead of everything else queued.
- `t0` and `t3` are SHOTZ's clock **in seconds**, any origin (section 7, last item).
- With `t3` = SHOTZ's clock at receipt: `rtt = (t3 − t0) − (txMono − rxMono)`;
  `offset = ((rxMono − t0) + (txMono − t3)) / 2`, so StruKture's mono ≈ SHOTZ's clock + offset.
- Keep the sample with the smallest rtt among those of the last 8 s. The error is at most rtt/2; SHOTZ warns and holds
  on it (section 14 rule 4).
- `welcome` echoes hello #2's `t0` with the same four stamps: it is the first sample. **SHOTZ applies no transport
  before a sample exists.**
- A computer whose outputs are held answers pings too, so SHOTZ's clock for the STANDBY is ready at a takeover.
- **One-way delay per line.** Every `transport` and `mirror` line carries `sentMono`, StruKture's mono when the line was
  made. SHOTZ measures `d = (t_receipt + offset) − sentMono` for every line, within ±rtt/2. The delay hold (section 14
  rule 4) and the pause bound (section 20) use it. Time replies go ahead of every other line, so a good rtt says
  nothing about how late transport lines are: only `d` does.
- SHOTZ's clock is a monotonic clock in **seconds**: in SHOTZ, `t = (performance.timeOrigin + performance.now()) / 1000`,
  the clock of `ClockReading.epochMs` divided by 1000. Its origin does not matter (Unix-like in SHOTZ; the examples use
  a small one).

## 8. Transport or mirror: the role rule

Every computer serves exactly one of two playheads to every connection:
- **`transport`** — only while `held` is false **and** the bridge's role is `live` or `off`;
- **`mirror`** — otherwise: while held (boot, ambiguous, STANDBY), and in the instant between a gate release and the
  role change that follows it.

So a computer whose outputs are held never sends a `transport` line. A client that reads only `transport` can never
follow a STANDBY.

**The role line**, sent at once on every change of role, epoch, `claimsTerm` or held, and right after `welcome`:

```json
{"v":1,"type":"role","role":"live","from":"standby","epoch":8,"claimsTerm":true,"held":false,"serves":"transport","cause":"handover","atMono":91240.120000,"designation":"BACKUP","peer":{"host":"FOH-A","designation":"MAIN"},"fireFloor":{"songId":"song_3f9c1a2b4d5e","sec":63.2}}
```

| Field | Meaning |
|---|---|
| `role`, `from` | `off` · `boot` · `ambiguous` · `standby` · `live` (BACKUP's own names; never `listen`, rule 7) |
| `epoch` | BACKUP's epoch; 0 while BACKUP is off |
| `claimsTerm` | false after a BACKUP role change to `live` with cause `enable` (a switch-on LIVE, which claims no term: `S:docs/BACKUP_PROTOCOL.md:290`; `S:cpp/juce_app/src/backup/BackupPeer.cpp:2868-2876`), until the next BACKUP role change; true otherwise. BACKUP settles the claim without a role change (`S:cpp/juce_app/src/backup/BackupPeer.cpp:597-601`), and neither `RoleChange` nor the status says so (`S:cpp/juce_app/src/backup/BackupPeer.h:31-43`), so the flag can stay false on a computer that now runs the show; section 14 rule 2 is safe either way |
| `held` | this computer's OutputGate holds (`S:cpp/juce_app/src/backup/OutputGate.h:39`) |
| `serves` | `transport` or `mirror`, by the rule above |
| `cause` | BACKUP's cause (`boot`, `enable`, `quiet`, `page`, `showLost`, `link`, `bye`, `forced`, `handover`, `handoverFailed`, `fenced`, `twoLive`, `off`; `S:cpp/juce_app/src/backup/BackupTypes.h:110-127`), or the bridge's own: `start` (a seed, rule 5), `gate` (the gate moved before the role change arrived) |
| `atMono` | when the change happened, on StruKture's clock |
| `designation` | `MAIN` · `BACKUP` · null with BACKUP off |
| `peer` | `{host, designation}` of the other computer, or null |
| `fireFloor` | a planned hand-over's fire floor `{songId, sec}` (`S:cpp/juce_app/src/backup/BackupPeer.h:38-39`), else null. **Information only:** `sec` is the old LIVE computer's **engine** (render) position at the hand-over (`S:docs/BACKUP_PROTOCOL.md:268-269`), what StruKture's own cues fire by (`S:frontend/src/engine/backupHooks.ts:76`); it is not a heard position, about one output latency ahead of it |

**StruKture's ordering rules** (normative for StruKture; they make "the role line always comes first" true):
1. The bridge keeps four values: `held` (from its own OutputGate listener), and `role`, `epoch` and `claimsTerm` (from
   BACKUP's role changes). They come only from a role change, or from a seed (rule 5). The bridge keeps them whether
   or not it is running, so a start serves them at once.
2. Every change of any of them is handled under **one lock**: recompute `serves`; if it becomes `mirror`, drop every
   `transport` line still queued for every connection (the tick slot and the change lines); queue the role line at
   control priority; if it becomes `transport`, queue a `transport` (reason `role`) **after** the role line. A gate
   notification that does not change `held` (BACKUP switched on or off, a DMX tail ending) changes nothing.
3. So a release never sends a `transport` before its role line, and after a hold's role line no `transport` follows.
   Transport lines already handed to the socket (up to its send buffer, at least 64 KiB in JUCE:
   `S:cpp/build-redesign/_deps/juce-src/modules/juce_core/network/juce_Socket.cpp:113-128`, the fetched JUCE 8.0.4,
   not tracked) can still arrive before a hold's role line; each carries the old role and epoch, and none follows it.
4. **Threads.** The gate listener and the role change run on the thread that moved the gate or drained BACKUP's
   effects: one of BACKUP's own threads, or the **message thread** (WebBridge's construction, and BACKUP's `configure`,
   `start`, `stop`, `takeOver` and the page's messages: `S:cpp/juce_app/src/WebBridgeBackup.cpp:100`;
   `S:cpp/juce_app/src/backup/BackupPeer.cpp:502-521`, `:3213`, `:3254`, `:3336`, `:3411`, `:3566`, `:3719`;
   `S:cpp/juce_app/src/backup/OutputGate.h:7-8`). Within one drain the gate moves first, then the role change
   (`S:cpp/juce_app/src/backup/BackupPeer.h:29-30`; the effects run in order, `BackupPeer.cpp:502-531`). The bridge
   only stores, queues and wakes its own thread there; its lock is short and never held across a socket call.
5. **Seeds.** BACKUP's `start()` sets role `boot` (or `ambiguous`) without a role change
   (`S:cpp/juce_app/src/backup/BackupPeer.cpp:3179`, `:3202`). So when BACKUP is wired (StruKture's start) the bridge
   is seeded first, before BACKUP may start: role `off`, epoch 0, held as the gate is (held when BACKUP is on at boot);
   and, when BACKUP is on at boot, again after `start()`: the role and epoch BACKUP reports (`S:cpp/juce_app/src/backup/BackupPeer.cpp:2909-2912`), held from the
   gate, cause `start` — **only if no role change has reached the bridge since the first seed** (BACKUP's threads run
   from `start()` on, `:3212`, and a newer role change must win). At boot that is role `boot`, held, so `mirror`. A
   seed is never `live`, so a seed always claims a term.
6. **BACKUP switched off** while the bridge runs (`S:cpp/juce_app/src/backup/BackupPeer.cpp:3337-3350`, on the message
   thread): the gate releases (a held computer's listener hears held = false), then the gate says BACKUP off (held
   unchanged; `S:cpp/juce_app/src/backup/OutputGate.cpp:35-47`, `:89-102`), then a role change `off` with **epoch =
   BACKUP's last known epoch**, not 0 (`BackupPeer.cpp:3347-3348`). The bridge maps every role
   `off` to epoch 0, `claimsTerm` true, designation and peer null. It ends with role `off`, epoch 0, held false, serving
   `transport`.
7. **`listen`.** A first switch-on of a computer whose designation was never set listens 3 s with its outputs as they
   are, and BACKUP makes no role change for it (`S:cpp/juce_app/src/backup/BackupPeer.cpp:3393-3401`;
   `S:cpp/juce_app/src/backup/BackupTypes.h:25`; the gate does not hold, `S:cpp/juce_app/src/backup/OutputGate.cpp:49-61`).
   The bridge keeps the role it had (normally `off`, serving `transport`) until BACKUP's next role change (`live` or
   `boot`, `S:cpp/juce_app/src/backup/BackupPeer.cpp:1304-1318`, `:2864-2884`) arrives. It never sends role `listen`.

## 9. transport

```json
{"v":1,"type":"transport","seq":4812,"sentMono":91234.567891,"monoSec":91234.567891,"wallSec":1792500000.123456,"positionSec":63.214587312,"playing":true,"state":"playing","rate":1,"rateV":100,"durationSec":214.360000,"loop":null,"song":{"id":"song_3f9c1a2b4d5e","sha256":"9b2c…64 hex…","name":"Demo Song A","setIndex":3},"incoming":null,"role":"live","epoch":7,"claimsTerm":true,"lagMs":2.1,"pushAgeMs":180,"reason":"tick"}
```

The field order is fixed (StruKture builds the line by hand, as the UNREAL BRIDGE does).

| Field | Meaning |
|---|---|
| `seq` | rises strictly within a connection (shared with `mirror`); gaps allowed. Reset on `welcome`; drop a `seq` ≤ the last. |
| `sentMono` | StruKture's mono when the line was made (section 7) |
| `monoSec` | in state `playing`: the moment `positionSec` is heard. Normally `sentMono`; after a play, a seek, a loop wrap or a cue-and-play it is **ahead**, by up to the output latency (at most 1 s): `positionSec` is the target, not heard yet (SHOTZ applies such a line at `monoSec`, section 14 rule 3). In every other state: the moment the line was made (`sentMono`); `positionSec` is then where the music stops, which is heard about one output latency later (rendered audio keeps sounding that long, `S:frontend/src/engine/clock.ts:38-45`) |
| `wallSec` | `monoSec` as Unix time, information only |
| `positionSec` | playing: the **heard** song position at `monoSec`. Otherwise: the engine position, where the music stops (`S:frontend/src/engine/clock.ts:333-334`). No Timecode lead, no TC offset |
| `playing` | true only in state `playing` |
| `state` | `playing` · `paused` · `loading` · `stale` (below) |
| `rate` | the exact playback speed, TEMPO and DECK SYNC included |
| `rateV` | the TEMPO readout in percent, information only |
| `durationSec` | the song's length; 0 when unknown |
| `loop` | `{a, b}` while the loop is on with both ends, else null |
| `song` | `{id, sha256, name, setIndex}` or null with no song. `id` is StruKture's song id, opaque (`song_<sha12>`, `song_<sha12>_<tag>` or a legacy form); `sha256` is the song's audio fingerprint, 64 lowercase hex, or null when the song is not hashed; `setIndex` is the 1-based place in StruKture's set list, 0 when not in it |
| `incoming` | `{id, sha256, name, failed}` of the song being loaded, in state `loading`; else null. `failed` is true when StruKture's activation of that song ended without its engine taking it (its analysis failed): the line stays `loading` until the next song switch or activation (below) |
| `role`, `epoch`, `claimsTerm` | as in the last role line: role always `live` or `off` on a transport line |
| `lagMs` | how late StruKture's interface handed this playhead to the native side (its own clock mapped onto mono); StruKture back-dates the anchor by it. **null** when the push carried no mapped reading time, or one out of range (−5 ms … 2.5 s): StruKture then anchors the push at its arrival, as the UNREAL BRIDGE does (`S:cpp/juce_app/src/UnrealBridgeServer.cpp:1337-1345`), and the delay is unknown |
| `pushAgeMs` | how long since StruKture's interface last pushed the playhead |
| `reason` | `connect`, `tick`, `play`, `pause`, `seek`, `loop`, `song`, `rate`, `stale`, `role`, `stopping`: information only. Two changes that meet travel as one line under one reason. **Never decide by `reason`.** |

**States** (exactly one per line):

| `state` | `playing` | `positionSec` | SHOTZ's reading |
|---|---|---|---|
| `playing` | true | heard at `monoSec`; held there until `monoSec` | running, applied at `monoSec` (section 14 rule 3) |
| `paused` | false | where the music stops, or a paused seek's target; a stop is paused at 0 s | stopped, `stop: 'parked'` |
| `loading` | false | the previous song, held where it was heard; `incoming` names the next song (with `failed` after a switch whose song never loaded) | stopped, `stop: 'held'` |
| `stale` | false | where StruKture extrapolated to when its interface went silent | stopped, `stop: 'silent'` |

Section 14 rule 4 gives SHOTZ's stop tag for every other reason to stop.

**When it is sent:** every 50 ms (20 Hz) while this computer serves `transport`, paused too; and at once on every change.
**Every change gets its own line, in order:** a line made by a change (any `reason` but `tick`) is never replaced by a
later line; only `tick` lines are latest-wins. Changes StruKture makes in one action (a seek is a pause and a play in one
call) are one line. StruKture's interface pushes the changes of each action separately and in order, never merging two
actions into one push, so changes from two actions are two lines, however close together.

**One line per change** (the UNREAL BRIDGE's rules, `S:docs/UNREAL_BRIDGE_PROTOCOL.md:451-501`, with states):

| In StruKture | The line |
|---|---|
| Play from pause | `playing`, the position, `monoSec` ahead (reason `play`) |
| Pause | `paused` at the position where the music stops (reason `pause`) |
| Stop | one `paused` line at 0 s |
| Seek while playing, loop wrap | one `playing` line at the target, `monoSec` ahead — never a `paused` line between |
| Seek while paused | `paused` at the target (reason `seek`) |
| Cue-and-play (Transport › Start, DECK SYNC, TC FOLLOW, Lyrics PLAY from pause) | one `playing` line at the target, `monoSec` ahead (reason `play`) |
| TEMPO step | one `playing` line at the new `rate`, `monoSec` ahead by at most about 3 ms (reason `rate`) |
| A song switch starts | `loading`: the previous song held where it was heard, `incoming` named (reason `song`) |
| The new song is in the engine | the new song at 0 s, `incoming` null (reason `song`) |
| A switch whose song never loads (its analysis fails) | the `loading` line stays, with `incoming.failed` true (reason `song`), until the next song switch or activation. Not the engine's song again, as the UNREAL BRIDGE does (`S:docs/UNREAL_BRIDGE_PROTOCOL.md:488-490`): StruKture's clock then holds the new song's audio while its engine keeps the previous song (`S:frontend/src/engine/songs.ts:203-222`, `:163`; `S:frontend/src/engine/transportReading.ts:58-69`, `:84-95`), so naming the engine's song would pair the previous song's id and sha256 with the new song's audio |
| StruKture's interface silent for **1.5 s** while playing | `stale` (reason `stale`) |
| The interface answers again | its state (reason `play` or `seek`) |
| A role change | the role line first, then (serving `transport`) a line with reason `role` |
| The bridge stops, StruKture closes, the port moves, NEW TOKEN | one last line, reason `stopping`, then `bye` |

So **SHOTZ never infers a pause, a seek or a song change**: each is a line of its own, sent at once, with an explicit
`state`, position and song.

**What a line means** (the UNREAL BRIDGE's formula): with `tc` SHOTZ's clock now and `offset` from section 7, in
state `playing`: `p = positionSec + rate × max(0, (tc + offset) − monoSec)` — held at `positionSec` until `monoSec`,
never extrapolated backwards; with `loop`, when `p ≥ b` while `positionSec < b`: `p = a + fmod(p − a, b − a)`; clamp
to `[0, durationSec]` when `durationSec` > 0. In every other state: `p = positionSec`. "Held at `positionSec` until
`monoSec`" means the line is **not in force** before `monoSec`: until then the audience still hears the previous
segment, and SHOTZ keeps the reading it had (section 14 rule 3 says how SHOTZ applies it).

## 10. mirror, show, info, feed

### 10.1 mirror

Sent instead of `transport` while this computer serves `mirror`: right after each role line, then once a second.

```json
{"v":1,"type":"mirror","seq":4813,"sentMono":91241.000000,"monoSec":91241.000000,"positionSec":64.010000000,"playing":true,"song":{"id":"song_3f9c1a2b4d5e","sha256":"9b2c…"},"role":"standby","epoch":8}
```
- What this computer's playhead shows (a STANDBY's follows the LIVE computer's, and freewheels when that feed is late).
  **For display and checks only** ("BACKUP in step ±12 ms"). SHOTZ never follows a `mirror` line and never applies it to
  its transport.

### 10.2 show

The set list and the song data notice. Sent after `welcome` and on change (StruKture debounces it by 250 ms).

```json
{"v":1,"type":"show","rev":42,"name":"Tour 2027","path":"D:/Shows/Tour 2027.struk","dirty":false,"savedAtMs":1793628130000,"fps":"30","fpsRational":[30,1],"df":false,"tcLeadMs":40,"tcStop":"hold","active":"song_3f9c1a2b4d5e","songs":[{"id":"song_3f9c1a2b4d5e","sha256":"9b2c…","name":"Demo Song A","durationSec":214.36,"tcOffset":"01:00:00:00","tcOffsetSec":3600,"rev":3}]}
```

| Field | Meaning |
|---|---|
| `rev` | rises every time anything in this message changes; starts again at 1 with a new `session` |
| `name`, `path` | the open show's name and `.struk` path ("" when none) |
| `dirty`, `savedAtMs` | the show has changes not saved yet; when it was last saved (ms since 1970, 0 = not this run) |
| `fps`, `fpsRational`, `df` | the project frame rate as StruKture names it, as an exact fraction, drop-frame |
| `tcLeadMs`, `tcStop` | Settings › TIMECODE: the Timecode lead (ms) and "When the transport stops" (`hold` or `silent`) (`S:frontend/src/settings/settings.ts:317`; `S:frontend/src/engine/tcHealth.ts:107`) |
| `active` | the song StruKture's engine holds, or null |
| `songs[]` | the set list in order: `id`, `sha256` (or null), `name` (at most 120 characters), `durationSec` (or null), `tcOffset` (`HH:MM:SS:FF`), `tcOffsetSec` (at the project rate), `rev` |
| `songs[].rev` | a counter per song for this StruKture run: it rises when StruKture marks that song's own work changed (notes, keyframes, cues, sections, stems) while it is the active song |

- A set list over 500 songs is cut to the first 500, with `"truncated":true`.
- **What `rev` is for.** It is a trigger, never a diff, never the data. SHOTZ still reads the song data from the `.struk`
  and library files it imports. A rise tells SHOTZ "something changed in StruKture: check". `dirty:true` means the
  change is not in the files yet. StruKture's per-song counter is coarse: a library-only edit outside the
  active song may not raise it.
- **With BACKUP**, both computers send `show`. SHOTZ takes set-list checks and re-sync triggers from one of them only
  (section 14 rule 12); the other's `rev` is information.

### 10.3 info

Once a second and at once on a change.

```json
{"v":1,"type":"info","feeder":{"host":"FOH-SHOTZ","version":"0.11.0","fake":false},"plugin":{"present":true,"on":true},"outputLatencyMs":42.7,"clients":2,"statusIn":{"lines":1520,"msgs":20311,"dropped":0,"notFeeder":0,"bad":0,"overCap":0}}
```
- `feeder`: the feeding connection, or null.
- `plugin`: whether StruKture has an analyzer plugin with id `shotz` registered (`present`) and switched on (`on`).
- `outputLatencyMs`: StruKture's music output latency as its interface measures it (the engine position minus the heard
  position, divided by the rate, while playing), or null until measured.
- `statusIn`: counts since the bridge started.

### 10.4 feed

`{"v":1,"type":"feed","feeder":true,"reason":"promoted","by":null}` — sent when this connection starts or stops being
the feeder. `reason`: `promoted`, `took` (this connection's `takeFeed`), `taken` (another's; `by` names its host),
`displaced` (a real client took the feed from this fake), `reclaimed` (the feeder that left came back within 20 s:
`feeder:true` to it, `feeder:false` with `by` to the one promoted meanwhile). `welcome.feeder` gives the starting value,
including a feed inherited by a replacing connection (section 6 rule 4).

## 11. SHOTZ → StruKture

### 11.1 The heartbeat hello

After `welcome`, SHOTZ sends a `hello` every second, without `tokenId`, `clientNonce` or `proof` (ignored if present):

```json
{"v":1,"type":"hello","app":"SHOTZ","version":"0.11.0","host":"FOH-SHOTZ","show":"Tour 26","takeFeed":false,"clock":{"offsetMs":86111110.9,"rttMs":0.42,"samples":9},"follow":{"state":"following","thisComputer":true,"why":"","songId":"song_3f9c1a2b4d5e","sha256":"9b2c…","errMs":0.8}}
```
- `clock.offsetMs` = the section 7 offset × 1000 (here the welcome's sample of Appendix A with `t3` = 5123.457220);
  `rttMs` its rtt.
- `connected` = a hello within the last 3 s. 20 s with nothing heard → `bye silent`.
- `follow.state`: `following` (SHOTZ follows this connection), `held` (it holds; `why` says why), `idle`.
- Information only, for Settings and the LOG, except `takeFeed` (section 6). No StruKture behaviour reads the rest.

### 11.2 status

```json
{"v":1,"type":"status","seq":118,"msgs":[["/shotz/status/program",3,16],["/shotz/status/cam/3",1],["/shotz/status/cut",3,412,"12",63.25,4242]]}
```
- Each entry is `[address, arg, …]`: exactly the messages and arguments of SHOTZ's status protocol 1 over OSC (SHOTZ
  design §11.3 with S1.13: `hello`, `state`, `armed`, `held`, `song`, `program`, `preview`, `cam/<n>`, `pvw/<n>`,
  `cut`, `standby`, `next`), in the OSC argument order, as JSON numbers and strings.
- The entries, for reference (StruKture's bridge checks their shape, never their meaning; the SHOTZ plugin reads them):

  | Address | Arguments |
  |---|---|
  | `/shotz/status/hello` | `"SHOTZ"`, SHOTZ's version, protocol `1`, session (whole seconds) |
  | `/shotz/status/state` | protocol `1`, mode (`rehearsal`, `chase`, `step`, `manual`), armed, held, halted, songGuard (each 0 or 1) |
  | `/shotz/status/armed`, `/shotz/status/held` | 0 or 1 |
  | `/shotz/status/song` | SHOTZ's title, StruKture's song id as SHOTZ holds it (`""` when not linked), 1-based set position (0 = none) |
  | `/shotz/status/program`, `/shotz/status/preview` | camera (0 = none), SHOTZ's camera-lane count |
  | `/shotz/status/cam/<n>`, `/shotz/status/pvw/<n>` | 1 while camera n is on program (preview), else 0 |
  | `/shotz/status/cut` | camera, `cutSeq` (1, 2, 3 … per program change in a session), cue number (`""` for a punch), song seconds (−1 = none), session |
  | `/shotz/status/standby` | camera, cue number, seconds to the cut |
  | `/shotz/status/next` | next camera (0 = none), cue number, seconds to it (−1 = unknown) |

- **Checks, per entry** (a failing entry is dropped and counted; the rest of the line is kept):
  - the address matches `^/shotz/status/[A-Za-z0-9/_.-]{1,48}$`;
  - at most 8 arguments, each a finite number or a string of at most 200 characters (control characters removed).
- **Per line:** at most 64 entries; `seq` rises within the connection (a `seq` ≤ the last is dropped).
- **Rate per connection:** at most 100 status lines and 600 entries a second (SHOTZ's own budget is 300 a second, §5.7 of
  the SHOTZ design); over that, dropped and counted, one LOG line a minute.
- **SHOTZ sends** the same messages, at the same moments, as its OSC status out does: levels on change and at every
  refresh (1, 2 or 4 a second, default 2), `cut` and `standby` as events, `next` 10 a second while 0 ≤ seconds ≤ 4,
  `/shotz/status/hello` every 5 s. A `cut` is sent when the picture shows on program (SHOTZ's timing, by default delayed by its output
  latency); StruKture delivers on receipt and never holds a status line.

### 11.3 How StruKture delivers status (normative for StruKture)

- Only the feeder's lines (section 6).
- Each entry becomes one `OscRouter::InboundMessage` (`S:cpp/juce_app/src/OscRouter.h:31-37`): `sourceLabel`
  `"shotz-bridge"`, the address, the arguments (a whole number that fits in 32 bits as an integer, any other number as a
  double, strings as strings), `remoteHost` and `remotePort` = SHOTZ's address and TCP port.
- Delivered **on the message thread** (`MessageManager::callAsync` with an alive guard, as the UDP receiver does,
  `S:cpp/juce_app/src/OscRouter.cpp:104-107`) through `OscRouter::deliverInbound` (`:200-207`), in order. From there they
  take the same path a UDP datagram takes: the inbound callback (`S:cpp/juce_app/src/WebBridge.cpp:2077-2087`), the
  `strukture_osc` batch (`S:cpp/juce_app/src/MainComponent.cpp:1115-1120`), the page's `onOscIn` listeners
  (`S:frontend/src/engine/oscIn.ts:55-66`), the analyzer feed, which matches by address only
  (`S:frontend/src/engine/analyzers.ts:121-136`).
- **Never** through a UDP receiver and **never** `OscRouter::noteInbound` (`S:cpp/juce_app/src/OscRouter.cpp:101`): SHOTZ
  is never a BACKUP witness (`S:cpp/juce_app/src/WebBridgeBackup.cpp:343-358`;
  `S:cpp/juce_app/src/backup/BackupLiveness.cpp:90-95`, `:113-120`).
- Delivered on a STANDBY too: its plugin stays warm for a takeover, and what its ROUTING sends is held there anyway, by
  the gate (G1 OSC, G2 DMX; `S:cpp/juce_app/src/backup/OutputGate.h:2-5`) and the page's MIDI hold (`:74-75`).
- Delivered whether or not a SHOTZ plugin exists: with none, no lane reads them and StruKture logs that once.
- Known limit, the same as OSC's: the `strukture_osc` batch is emitted only while StruKture's web view **component**
  is set visible (`S:cpp/juce_app/src/MainComponent.h:83-87`; JUCE's `emitEventIfBrowserIsVisible` checks the
  component's own flag, `cpp/build-redesign/_deps/juce-src/modules/juce_gui_extra/misc/juce_WebBrowserComponent.cpp:608-612`
  in the fetched, untracked JUCE). That is not the same as the window being minimised. StruKture hides the component
  while its page loads or reloads, and after a page error or a boot timeout (it shows its diagnostic overlay instead;
  `S:cpp/juce_app/src/MainComponent.cpp:1396-1416`, `:1444-1458`, `:1463-1473`, `:1482-1489`). Then no status reaches a
  plugin (a refresh restores the levels; a cut in that time is lost), and no native call of the page completes either
  (JUCE delivers completions the same way, `juce_WebBrowserComponent.cpp:339-347`): the page's playhead pushes stop, so
  SHOTZ holds on `pushAgeMs` and StruKture marks the playhead `stale` (section 9).

### 11.4 The OSC 9120 path

SHOTZ's OSC status out to UDP 9120 (wave 10) stays: it is the path for a StruKture without the bridge. **SHOTZ sends
status to each StruKture computer by exactly one path, `osc` or `bridge`, and never falls back from the bridge to UDP by
itself** (a UDP sender on the MAIN's address is a BACKUP witness, the case the bridge removes). The SHOTZ plugin drops a
`cut` whose (session, `cutSeq`) is not newer than the last one it took, whichever path brought it.

## 12. Send order, rates and limits

**StruKture's send order per connection:** time replies > control lines (`welcome`, `role`, `feed`, `error`, `bye`) >
`transport` change lines (in order) > `show` > the latest `transport` tick > `mirror` and `info`. `show` can be up to
256 KiB and is re-sent on any edit (a `dirty` flip too), so it never goes ahead of a pause. The lines that follow
`welcome` (`role`, `show`, `info`, then the first `transport` or `mirror`, section 5) are queued in that order before
anything else and keep it.

| Limit | Value |
|---|---|
| Paired connections | 4 per computer |
| Pending connections | 2 per address, 16 in all |
| Pairing deadlines | 2 s, 2 s, 4 s in all |
| SHOTZ line, before pairing | 64 KiB (fatal) |
| SHOTZ line, after pairing | 1 MiB (fatal); over 64 KiB dropped, not fatal |
| StruKture line | 256 KiB |
| JSON depth | 32 |
| Bad lines in a row | 5 (fatal) after pairing; 1 before |
| Queued bytes per connection | 1 MiB → `bye slow` |
| Time replies | 50 a second |
| Status | 100 lines and 600 entries a second; 64 entries a line; 8 arguments; 200 characters |
| transport | every 50 ms, and at once on a change |
| mirror, info | once a second, and at once on a change |
| show | on change, debounced 250 ms |
| StruKture's interface stale | 1.5 s without a playhead push while playing |
| StruKture's interface keep-alive | a playhead push at least every 200 ms while playing, every 1 s paused |
| Silence | 20 s without a line from SHOTZ → `bye silent` |
| Feed reclaim | 20 s (`feedReclaimSec`, section 6 rule 6) |

## 13. BACKUP STRUKTURE: what SHOTZ sees

**Setup.** Each computer runs its own SHOTZ BRIDGE with its own settings and token. Its prefs are device-local, so
BACKUP copies neither, as it copies none of the other bridges (`S:frontend/src/settings/backupSettings.ts:322` lists
them; StruKture adds the SHOTZ BRIDGE to that note). SET TOKEN gives both the same token so SHOTZ stores one. SHOTZ
dials both computers and pairs with both, and sends status to both (each computer's feeder is its own).

**On a computer that is held** (boot, ambiguous, STANDBY): the bridge keeps listening and keeps its connections;
pairing, time replies and status delivery go on; it sends `role`, then `mirror` once a second, and never `transport`.

**A planned hand-over** (`S:docs/BACKUP_PROTOCOL.md:262-273`), Y LIVE at epoch e, X STANDBY:
1. At T_Y, Y's gate holds. Y's bridge drops its queued transport lines, sends `role {role:"standby", held:true, serves:"mirror", cause:"handover", epoch:e}` (possibly just after a `role` with cause `gate`, sent the instant the gate moved, before BACKUP's role change arrived), then `mirror`.
2. SHOTZ stops at once: the followed connection stopped serving `transport` (a stopped reading, `stop: 'silent'`: the
   playhead source went away, section 14 rule 4).
3. At T_X + 20 ms (`promoteAfterMs`, `S:cpp/juce_app/src/backup/BackupTypes.h:44`), X goes LIVE at e' > e: `role {role:"live", serves:"transport", epoch:e', claimsTerm:true, fireFloor}`, then `transport` (reason `role`).
4. SHOTZ follows X: a new stream, so a locate. The cues in the gap of about 20 ms plus delivery are planned, not fired.
   SHOTZ's own stream floor (SHOTZ design D45: a stream locate never re-arms a cue fired since the last locate) stops a
   re-fire. `fireFloor` is StruKture's engine position, not heard (section 8): SHOTZ shows it and never floors by it.

**A crash of the LIVE computer:**
1. Its connections close, or go silent (whole-computer loss). Whether a crashed StruKture process always resets its TCP
   connections on Windows is unverified; SHOTZ handles both.
2. SHOTZ stops within `stallMs` (`stop: 'silent'`).
3. After 3 s of quiet with no veto (`S:docs/BACKUP_PROTOCOL.md:229-240`, `:254-256`), the STANDBY goes LIVE at a newer
   epoch: `role live`, then `transport`. SHOTZ makes a locate.

**Two LIVE.** StruKture fences two LIVE at one term at once. Meanwhile SHOTZ applies section 14 rule 2: a LIVE computer
that claims a term outranks one that does not (`claimsTerm:false`); between two that claim, the strictly higher epoch;
a tie, or two that claim none, → neither until BACKUP settles it.

**BACKUP off** (one computer): role `off`, epoch 0, serves `transport`. With one typed host that is followable. Two typed
hosts both saying `off` is a set-up error: SHOTZ follows neither and says so.

**Switching BACKUP on** (`S:docs/BACKUP_PROTOCOL.md:290`; `S:cpp/juce_app/src/backup/BackupPeer.cpp:3393-3409`,
`:2864-2884`):
- **The first switch-on of a computer whose designation was never set** listens 3 s with its outputs as they are. BACKUP
  makes no role change for it, so the bridge keeps saying what it said (normally role `off`, serving `transport`) and
  SHOTZ keeps following it, as the music goes on (section 8 rule 7). Then one of the two cases below.
- **A computer that sent show output in the last 2 s** goes LIVE at once with nothing held and **claims no term**: role
  `live`, cause `enable`, `claimsTerm:false`, its stored epoch. It stays followable when it is the only LIVE one; it
  never outranks a LIVE computer that claims a term (section 14 rule 2). BACKUP settles the claim when the peer first
  answers: if the peer runs the show, this computer stands down (a role change to `standby`, cause `enable`).
- **Otherwise** its gate holds and it boots: role `boot` (cause `enable`), held, `mirror`, until BACKUP's boot decision
  (`S:docs/BACKUP_PROTOCOL.md:277-288`).

**Never a witness.** The bridge's traffic never counts as a BACKUP liveness witness and adds no veto: SHOTZ can never
delay, block or cause a takeover through the bridge.

## 14. Client rules (SHOTZ)

1. **Before anything:** `serverProof` checked (section 5) and a clock sample (section 7). Until both, the connection is
   not followable and SHOTZ applies nothing from it (a source that was followed before stops, `stop: 'silent'`).
2. **The one-computer selector.** A connection is a *candidate* when it is paired, its clock error is within
   `maxClockErrMs` (rule 4), its last role line says `serves:"transport"`, and its last `transport` line arrived within
   `stallMs`. Among the candidates of one source (its typed hosts):
   - **Role `live`.** A candidate that claims a term (`claimsTerm:true`) always outranks one that does not, whatever
     their epochs: a switch-on LIVE stands down as soon as it meets a LIVE peer (`S:docs/BACKUP_PROTOCOL.md:290`).
     Among those that claim a term, the strictly highest epoch wins; a tie at the top → none. When none claims a term:
     exactly one such candidate → it; two or more → none, until BACKUP settles it and the one that stands down sends
     its role change.
   - **The epoch memory.** SHOTZ keeps, per source, the highest epoch it has seen on a `live` role line that claims a
     term. A `live` candidate whose epoch is lower is not followable, claimant or not. The memory resets when every
     paired connection of the source reports `off`, when the operator presses RESUME (or FORGET EPOCHS), and when SHOTZ
     restarts — so a BACKUP set up again (a restored or freshly written `backup.json` goes on from the epoch stored in
     it, `S:docs/BACKUP_PROTOCOL.md:194-195`, `:288`) needs one press, never a restart. The hold names it: `"FOH-B" is
     LIVE at epoch 5, older than epoch 7 seen before — RESUME to follow it`.
   - **Role `off`.** Followable only while it is the only paired connection of this source. BACKUP off means one
     computer: beside a `live` connection it is never followed, and two `off` connections are a set-up error (hold).
   - None followable → follow nothing (hold, rule 4) and say why.
3. **Applying a line** (from the followed connection only; never a `mirror`). Drop a `seq` ≤ the last. Let `m` be
   StruKture's mono now (SHOTZ's clock + `offset`).
   - A `playing` line whose `monoSec` ≤ `m` is applied at once as a running reading: `positionSec` at `monoSec`, stamped
     `monoSec` mapped onto SHOTZ's clock.
   - A `playing` line whose `monoSec` is **ahead** of `m` is **pending**: it is applied at `monoSec`, exactly as above.
     Until then the reading in force stays in force — the audience still hears the previous segment (before a play the
     music is still stopped; before a seek's or a loop wrap's target the old segment plays on). A newer `playing` line
     replaces a pending one; a line in any other state replaces it and applies at once.
   - Every other state is a stopped reading at `positionSec`, applied at once (rule 4 gives its tag).
   - **Never** put a future `ClockReading.epochMs` in SHOTZ's transport (it accepts stamps up to 2 s ahead,
     `MAX_STAMP_SKEW_MS` in `SHOTZ:src/core/live/transport.ts`, and would place the position before the target and run
     it into the target, firing cues just before a seek target or a loop start that were never heard: the hazard
     `S:frontend/src/engine/clock.ts:325-332` names). Never make up a stop for a pending line.
4. **Stops and holds.** Each of these is a stopped reading at once, and only a later `playing` `transport` of the same
   stream restarts motion:
   - state `paused` → `stop: 'parked'`;
   - state `loading`, or a song that fails rule 6 → `stop: 'held'` (the node's song policy: SHOTZ's Timecode Follow
     excludes such a reading as "a song this show does not know", SHOTZ design §9.1a.5);
   - **the playhead source went away** → `stop: 'silent'` (SHOTZ design D46: evidence of loss, so a Timecode Follow
     fails over to an agreeing source): state `stale`; `pushAgeMs` over **`pushHoldMs`** while playing; no `transport`
     for **`stallMs`**; the delay hold; the clock hold; a role line that stops this connection serving `transport`; the
     selector following nothing; a `bye`; a fatal error; the socket closing.

   | Threshold | Default | Range | Rule |
   |---|---|---|---|
   | `pushHoldMs` | 800 | 300–2000 | `pushAgeMs` over it while playing → hold |
   | `stallMs` | 250 | 150–1000 | no `transport` line for this long → hold |
   | `maxDelayMs` | 100 | 30–1000 | **delay hold:** the median of `lagMs + d` over the last 5 `transport` lines over it → hold until the median is back under. A null `lagMs` counts as 0, and SHOTZ warns when more than half the lines of the last 10 s have it null |
   | clock error | warn 10, `maxClockErrMs` 50 | 10–200 | best rtt/2 (section 7) over 10 ms → warn; over `maxClockErrMs` → not a candidate (rule 2) until a better sample |

   There is no extrapolation past `stallMs` (the UNREAL BRIDGE's "extrapolate at most 1 s" is not used).
   **`stallMs` trade-off.** On TCP one lost segment holds every later line until it is resent: fast retransmit needs
   about three more lines (150 ms at 20 Hz) plus a round trip; a retransmission timer takes longer (Windows' minimum is
   commonly cited as 300 ms; unverified). So on a lossy link one lost packet can trip 250 ms: SHOTZ stops for a moment,
   and a cue in the gap fires late, at the resume. A longer `stallMs` widens the pause bound of a real network stall by
   as much (section 20). 250 is for a wired show network; on Wi-Fi use 400, after `--check` has reported the gaps.
5. **Streams.** The stream of a followed connection is
   `strukture:<address>:<port>#<computerId>.<session>.<epoch>.<connection>`, `<address>:<port>` as SHOTZ dialed it. A
   change of computer, StruKture session, epoch or TCP connection is a new stream: SHOTZ's stream rule makes it a fresh
   fit and a locate. The reading's sender is the same string.
6. **Song identity.** A reading's song is `song.id` with `song.sha256`, checked against the songs SHOTZ imported:
   - a known id with its own sha256 → followed, even when other ids share that sha256 (the same audio twice in the
     set, `song_<sha12>` and `song_<sha12>_<tag>`, is two SHOTZ songs sharing one asset, linked by their ids: SHOTZ
     design S1.7, §5.3 "Linking");
   - a known id with another sha256 → hold auto-cut (`stop: 'held'`): the song changed in StruKture (re-sync);
   - an unknown id → hold as the song guard's unresolved song, whether or not its sha256 is known under another id (a
     re-keyed song: Re-sync);
   - song null, or state `loading` → hold (`stop: 'held'`);
   - a null `sha256` on either side → the id alone, with a warning.
7. **Rate.** On the bridge a TEMPO change is a new slope from the line's `positionSec` at `monoSec` at the exact `rate`:
   not a locate, because the position does not jump. A position that differs from SHOTZ's own prediction by more than
   SHOTZ's jump threshold is a jump under SHOTZ's normal rules. SHOTZ still warns when |rate − 1| > 0.3 %.
8. **Positions are song-local and heard.** SHOTZ never adds the Timecode lead to a bridge position. Its offset for the
   bridge starts at 0.
9. **Connecting.** No line at all for 3 s, or the socket closed → disconnected. A connect attempt gives up after 2 s. A
   connect that is refused or times out is tried again every **1 s** (cheap, and a restarted StruKture is followed
   within about a second of listening). After `retry:false`, stop until the token is edited; after `auth-wait`, wait
   `retryAfterSec`; after `busy`, every 10 s. After **`bye replaced`** on the connection SHOTZ is using, another program
   uses this `clientId` (section 6): stop reconnecting to that host and tell the operator ("another SHOTZ uses this
   client id — copied settings?") until the operator connects again. Any other close: again after 1 s.
10. **welcome.protocol ≠ 1** → `bye protocol`, close, hold.
11. **Status out:** one path per StruKture computer (section 11.4), to every paired computer, LIVE and STANDBY;
    `feed:true` only from the SHOTZ that cuts.
12. **Song data with two StruKture computers.** Set-list checks, "Changed in StruKture" and re-sync triggers come only
    from the followed computer; while none is followed, from the one whose `designation` is MAIN (where the import is
    done, SHOTZ design §5.1); with neither, from none. The other computer's `show` and `rev` are shown for information
    only: a STANDBY's copy can lag, and its library can hold the same audio under another id.

## 15. Errors and closing

| bye reason (StruKture) | message |
|---|---|
| stopped | StruKture's SHOTZ BRIDGE was switched off |
| closing | StruKture is closing |
| restarting | the SHOTZ BRIDGE moved to another port or network |
| replaced | the same SHOTZ connected again |
| token-changed | StruKture has a new SHOTZ BRIDGE token — pair again |
| silent | nothing heard for 20 s |
| slow | SHOTZ did not read fast enough (over 1 MB waiting) |

Before `stopped`, `closing`, `restarting` and `token-changed`, StruKture sends one last `transport` (reason `stopping`) to
connections it serves `transport`. SHOTZ's own `bye` reasons are free text for the LOG; `protocol` means it does not speak
StruKture's protocol.

| error code | fatal | when | message | extra |
|---|---|---|---|---|
| auth-challenge | no | hello #1 with this computer's `tokenId` | — | `nonce` |
| auth | yes | wrong `tokenId`, wrong proof, first line not a hello | wrong token — copy it from StruKture › Settings › SHOTZ BRIDGE | `retry:false` |
| auth-timeout | yes | pairing not done in 4 s | pairing did not finish in 4 s | |
| auth-wait | yes | the address is locked out | too many wrong tokens from this computer — try again in 60 s | `retryAfterSec` |
| auth-network | yes | the peer is not on the arrival adapter's subnet | StruKture accepts SHOTZ only from its show network (192.168.1.0/24) — or tick Allow routed computers in Settings › SHOTZ BRIDGE | |
| version | yes | a good proof, `v` ≠ 1 | this StruKture speaks SHOTZ BRIDGE protocol 1 | |
| busy | yes | 4 connections paired already | StruKture already has 4 SHOTZ connected | |
| too-big | yes | a line over the hard limit | a line over 1 MB (64 KB before pairing) | |
| bad-json | before pairing yes; after, the 5th in a row | not one strict JSON object in valid UTF-8, or deeper than 32 | a line was not a JSON object StruKture can read | |
| over-cap | no | a line over 64 KiB after pairing (at most once a minute) | a line over 64 KB was dropped — split status into smaller lines | `dropped` |
| not-feeder | no | `status` from a connection that is not the feeder (once per connection) | another SHOTZ feeds the SHOTZ plugin here — TAKE FEED in SHOTZ to feed it | `feeder` (host) |

`fatal:true` means StruKture closes after this line. Show the `message` to the operator as it is.

**Line shapes**, field by field (in this order; the extras of the table follow `fatal`):
- StruKture's `error`: `{"v":1,"type":"error","code":"<code>","message":"<text>","fatal":<bool>, <extra>}`. `message`
  is left out only on `auth-challenge`, which carries `nonce` instead. Extras: `retry:false` on `auth`;
  `retryAfterSec` on `auth-wait`; `dropped` (how many since the last `over-cap`) on `over-cap`; `feeder` (the feeding
  host, or null) on `not-feeder`. Protocol 1 has no requests, so there is no `id`.
- StruKture's `bye`: `{"v":1,"type":"bye","reason":"<reason>","message":"<text>"}` with a reason and message of the
  table above.
- SHOTZ's `bye`: `{"v":1,"type":"bye","reason":"<free text for the LOG>"}`.

## 16. StruKture's LOG

Every network event of the bridge is one line in StruKture's LOG under `shotz`. Never the token; only the address
before pairing; the host name in quotes after. Cuts and status are counted in Settings and in `info`, never one LOG line
each.

- info `SHOTZ BRIDGE on — this computer only (127.0.0.1:47970)` / `… listening on Ethernet 2 192.168.1.5 and this computer, port 47970` / `… listening on every adapter, port 47970 (reach it at 192.168.1.5 or 10.0.0.3)`
- error `SHOTZ BRIDGE could not start — port 47970 is already in use on this computer (another StruKture, or another program). Choose another port in Settings › SHOTZ BRIDGE and type the same one in SHOTZ.` (tried again every 5 s while the switch is on; one line, counted ×N)
- error `SHOTZ BRIDGE could not start — port <n> not taken: <why>`
- warn `SHOTZ BRIDGE — Ethernet 2 is on a Public network: Windows blocks StruKture there unless it is allowed on Public networks`
- info `SHOTZ BRIDGE off — 1 SHOTZ was told and let go` / `SHOTZ BRIDGE off`
- info `SHOTZ BRIDGE — made this computer's token (Settings › SHOTZ BRIDGE shows it)`; warn `SHOTZ BRIDGE — new token: every SHOTZ must pair again with it (2 were closed)`
- info `SHOTZ BRIDGE — "FOH-SHOTZ" (192.168.1.20) paired · SHOTZ 0.11.0 · feeds the SHOTZ plugin` (or `· watches — "X" feeds the SHOTZ plugin`; ` — a TEST CLIENT` appended for a fake)
- warn `SHOTZ BRIDGE — refused 192.168.1.33: wrong token. Copy the token from Settings › SHOTZ BRIDGE into SHOTZ.` (at most once a minute per address and code)
- warn `SHOTZ BRIDGE — 192.168.1.33 sent 5 wrong tokens in a minute — ignored for 60 s`
- warn `SHOTZ BRIDGE — refused 10.8.0.4: it is not on Ethernet 2's network (192.168.1.0/24). Tick Allow routed computers in Settings › SHOTZ BRIDGE if it reaches StruKture through a router or VPN.`
- info `SHOTZ BRIDGE — "FOH-SHOTZ" feeds the SHOTZ plugin now (took the feed from "LAPTOP")` / `(promoted)` / `(back
  after 3 s: took the feed back from "LAPTOP")`; info `SHOTZ BRIDGE — the TEST CLIENT "FAKE" asked for the feed: a real
  SHOTZ feeds the SHOTZ plugin, so it keeps it`
- info `SHOTZ BRIDGE — "FOH-SHOTZ" follows this computer` / `… holds: <why>` / `… follows another StruKture` (when the heartbeat's `follow` changes)
- info `SHOTZ BRIDGE — this computer stands by: SHOTZ gets its mirror, not its transport (epoch 7)`; info `SHOTZ BRIDGE — LIVE at epoch 8: SHOTZ can follow this computer now`; info `SHOTZ BRIDGE — LIVE by a switch-on (epoch 8, no term claimed): SHOTZ prefers a LIVE computer that claims its term`
- warn `SHOTZ BRIDGE — "Song B" did not load: SHOTZ is told it is still loading, so it holds until another song is picked or "Song B" is activated again`
- warn `SHOTZ BRIDGE — StruKture's interface stopped answering for 1.5 s while playing — SHOTZ holds at 63.2 s`
- warn `SHOTZ BRIDGE — "LAPTOP" sends status, but "FOH-SHOTZ" feeds the SHOTZ plugin: LAPTOP's status is ignored` (once per connection)
- warn `SHOTZ BRIDGE — SHOTZ sends status but no SHOTZ plugin is on: its cuts reach no lane` (once per run, from the page)
- warn `SHOTZ BRIDGE — "FOH-SHOTZ" sent more than 600 status messages a second: 37 dropped` / `… a line over 64 KB: dropped` / `… 3 status messages StruKture cannot use: dropped` (each at most once a minute)
- info `SHOTZ BRIDGE — "FOH-SHOTZ" left (closed)` / `(nothing heard for 20 s)` / `(replaced)` / `(read too slowly)`

## 17. Security

- **The token never travels**; HMAC-SHA256 over a fresh nonce from each side; a recorded session cannot be replayed.
- **`serverProof`** stops a program that does not hold the token from posing as StruKture: SHOTZ applies nothing before
  it has checked it.
- **What it does not do** (as the UNREAL BRIDGE, `S:docs/UNREAL_BRIDGE_PROTOCOL.md:930-939`): nothing after pairing is
  signed, so a program in the middle of the show network can relay a pairing and then inject lines — a transport to
  SHOTZ (wrong cuts), status to StruKture (ext:shotz.* lanes). After pairing, the bridge is exactly as trusting as OSC
  and Art-Net. Pick StruKture by an address the operator typed, or at 127.0.0.1 on the same computer; keep the show
  network to the show; make a NEW TOKEN after a guest computer was on it.
- **Why protocol 1 has no MAC per line**, although BACKUP has one (`S:docs/BACKUP_PROTOCOL.md:123-128`;
  `S:cpp/juce_app/src/backup/BackupPeer.h:4-5`): every other clock SHOTZ follows from StruKture — MTC, Art-Net, LTC and
  the OSC TIME stream — is unauthenticated too, so a MAC here alone would not keep a program on the show network from
  moving SHOTZ's cuts. A session key from K and both nonces with a MAC on every line is the candidate for a later
  optional feature (`"mac"` in `features`, section 19), when SHOTZ can follow the bridge alone.
- **Lockouts** spare loopback programs other than the one that failed (section 5).
- **The session is clear text**, as OSC and Art-Net are.
- **What a paired SHOTZ can do in StruKture:** feed `/shotz/status/*` messages into the inbound batch, and nothing else:
  no OSC IN routes, no AudioSlice lanes, no MCP, no playhead, no files. Everything it drives is a route the operator
  built on `ext:shotz.*` lanes.
- **Refusing strangers** is StruKture's job (lockouts, pending caps, the subnet rule).

## 18. The fake client and the golden session

**`scripts/shotz_bridge_fake.py`** (in StruKture's repo; Python 3.8 or later, standard library only; shipped in
`Helpers\shotz` beside this file):
- **Client mode** (a pretend SHOTZ): `--host`, `--port` (default: this computer's `shotz-bridge.json`, then
  127.0.0.1:47970); the token from `--token`, else `STRUKTURE_SHOTZ_TOKEN`, else this computer's `shotz-bridge.json`, else
  a prompt — never printed (its second line names where it came from and the `tokenId`); `--client-id`; `--feed` (status
  at 2 a second and a `cut` every 2 s through CAM 1–4, rising `cutSeq`); `--take-feed`; `--seconds`; `--json`;
  `--wrong-token`; `--pair HOST1 HOST2` (dials both, runs the selector of section 14 and prints each locate); `--check`.
  It says `fake:true`.
- **`--check`:** paired; `serverProof` right; while serving `transport`: 15 or more lines a second, longest gap 250 ms or
  less, `seq` rising; clock: 4 or more samples, best rtt 50 ms or less (clock error 25 ms or less); extrapolation
  against the fake's own (median 2 ms or less, worst 20 ms or less); one-way delay `d` median 20 ms or less, and
  `lagMs + d` under `maxDelayMs` (100) on the median of every 5 lines; every `transport` has `role`, `epoch` and
  `claimsTerm`, and with a song both `id` and `sha256` (a null sha256 is reported, not failed); no `transport` while
  the last role line said `mirror`. It reports the delay of each pause line, `lagMs` (median, worst, and how many were
  null) and `pushAgeMs` (median and worst), `info.outputLatencyMs`, the longest gap between lines and how many gaps
  were over 150 ms (the `stallMs` tuning of section 14; a standard-library script cannot see TCP retransmissions on
  Windows). A check that could not run (StruKture never played) is reported, not failed.
- **`--serve`** (a pretend StruKture): scripted play, pause, seek, stop, loop wrap, TEMPO step, a song switch with
  `loading`, a switch whose song never loads (`incoming.failed`), stale, a switch-on LIVE (`claimsTerm:false`), a role
  hand-over and a crash; `--designation main|backup`, `--epoch N`, `--port` and `--computer-id`, so two of them make a
  BACKUP pair; `--delay-ms N` holds back every line but time replies by N ms (a congested path, for the delay hold).
  SHOTZ builds and tests its client against it without StruKture.
  - **Two processes, one script, no link between them:** both take the same wall-clock times (Unix seconds; the two run
    on one computer in tests). `--play-at T0`: both play the same song from 0 s at T0, so their playheads agree.
    `--handover-at T`: the `main` process holds at T (role `standby`, cause `handover`, then `mirror`); the `backup`
    process goes LIVE at T + 0.020 at `--epoch` + 1 (role `live`, cause `handover`, `claimsTerm:true`, then
    `transport` reason `role`). `--crash-at T`: that process closes every socket at T, with no `bye`. `--live-at T`
    (with `--switch-on`): it goes LIVE at T with cause `enable`, `claimsTerm:false`.
  - `--pair HOST1 HOST2` against them prints exactly one locate at a scripted hand-over and holds between the two role
    lines; it never prints a locate onto a `claimsTerm:false` computer while the other is LIVE and claims a term.
- Exit codes as the UNREAL BRIDGE's fake (`S:docs/UNREAL_BRIDGE_PROTOCOL.md:1002-1009`): 0 ok, 1 a check failed, 2
  refused or a wrong `serverProof`, 3 could not connect, 4 no transport or mirror within 3 s of the welcome, 5 bad
  arguments or no token.

**The golden session `scripts/tests/shotz_bridge_session.jsonl`**, in the UNREAL BRIDGE's line format
(`S:docs/UNREAL_BRIDGE_PROTOCOL.md:1173-1178`): `{"scenario":"<name>"}` starts a scenario; `{"dir":"c2s"|"s2c","msg":{…}}`
lines in order; the placeholders `"<num>"`, `"<hex8>"`, `"<hex16>"`, `"<hex64>"`, `"<any>"` in `s2c` messages; the
server's nonce source injected as `9f1c2a7e5b3d4c60`. Two more kinds of line, for the SHOTZ BRIDGE:
- **`{"do":"<action>","args":[…]}`** — a call the harness makes on the server at that point. The actions:
  `setTransport [push]` (the page push of StruKture's prompt, including `pageMonoSec`), `setShow [show]`,
  `setInfo [info]`, `setGateHeld [held]`, `setBackupState [{role, from, epoch, cause, atMono, designation, peerHost,
  peerDesignation, fireFloorSong, fireFloorSec}]` (a BACKUP role change as `RoleChange` carries it), `seed [{role,
  epoch, held}]` (section 8 rule 5), `newToken []`, `setToken [token]`, `advance [sec]` (moves the injected mono and
  wall clocks by `sec` and runs the pump), `stop [reason]`.
- **`{"delivered":[[address, arg, …], …]}`** — every status entry the server handed to its status callback since the
  previous `delivered` line, in order, exactly.

A client-side replayer (SHOTZ, the fake in client mode) plays the `s2c` lines as its server and skips `do` and
`delivered` lines. Scenarios: `pair-and-follow`, `wrong-token`, `wrong-proof`, `pause-play-seek` (every change its own
line, in order, including a pause and a play pushed before the pump wakes), `loop-wrap` (one `playing` line at `a` with
`monoSec` ahead; never a `paused` line), `song-switch` (`loading`, then the new song at 0 s), `song-not-loaded`
(`loading` stays, `incoming.failed` true; no line names the previous song as `playing` or `paused` while the new song's
audio is in the clock), `stale`, `standby-mirror-and-release` (the role line first both ways; no `transport` while
held), `boot-held` (the two seeds: `role boot`, the stored epoch, `mirror`), `seed-after-role-change` (a role change
before the second seed wins), `switch-on-live` (`claimsTerm:false`; cleared by the next role change),
`first-switch-on` (no role change and no hold: role `off`, `transport` goes on), `backup-off` (gate release, gate off,
role change `off` with the known epoch → role `off`, epoch 0, `transport`), `status-to-plugin` (the feeder's entries
`delivered` in order; a bad entry dropped), `not-feeder`, `take-feed` (between two fakes; a fake never takes it from a
real client), `replace-inherits-feed`, `reclaim`, `over-cap` (a 70 KiB line dropped, the connection kept), `stop`,
`closing`. StruKture's C++ test, the fake's Python tests and SHOTZ's tests replay it; SHOTZ pins a copy.

**SHOTZ-side cases** (SHOTZ's tests against `--serve`, not lines of the golden file): a loop wrap with a cue 20 ms
before the loop start never fires it; a seek while playing fires no cue between the old position and the target; a
hand-over makes one locate and re-fires no cue; a `claimsTerm:false` LIVE never outranks a LIVE that claims a term;
the delay hold trips on a `--serve` that delays its lines by 200 ms.

## 19. Versioning

- `welcome.protocol` is 1, with `features`: `["transport","time","role","mirror","show","info","feed","status-in"]`.
- A client refuses any other protocol (`bye protocol`).
- Later additions are optional fields or new types, which older peers ignore. A change of meaning is protocol 2.

## 20. Safety (informative): what this protocol lets SHOTZ promise

**Terms.** P: the position where the music stops on a pause. M: the pause line's `monoSec`. L: StruKture's output
latency (`info.outputLatencyMs`). lag: the line's `lagMs` (StruKture's interface to its native side). d: the line's
one-way delay (section 7). τ: SHOTZ's delivery of a stopped reading to its engine (up to about 33 ms on its 30 Hz
runtime tick, less if SHOTZ delivers stops at once). r: the rate.

1. **Never a cue fired during a pause.** A pause is one `paused` line at P, sent at once, never replaced by a later line,
   and applied by SHOTZ at once (section 14 rule 3). The music is heard up to P about L after the pause was made
   (StruKture's output still sounds what it rendered, `S:frontend/src/engine/clock.ts:38-45`; the heard-position code,
   `:333-345`); SHOTZ stops when the line reaches its engine, about lag + d + τ after it. Until then SHOTZ follows the
   heard position.
   - **Late side:** SHOTZ can run past the music's stop by at most **r × max(0, lag + d + τ − L)** — zero whenever
     StruKture's own output latency covers the delivery. The delay hold (section 14 rule 4) stops SHOTZ following a
     connection whose lines arrive late as a rule (the median of `lagMs + d` over `maxDelayMs`, 100 ms), so a pause line
     later than that needs a sudden delay on that very line. Every term can be measured per line (`lagMs`, `sentMono`,
     `outputLatencyMs`), and the fake's `--check` reports them.
   - **Early side:** when lag + d + τ < L, SHOTZ stops up to r × (L − lag − d − τ) of song time before the music does:
     the line's P lies ahead of SHOTZ's heard position, and SHOTZ's transport takes a stop that far ahead as the same
     pause (its `STOP_LAG_FRAMES` rule, header of `SHOTZ:src/core/live/transport.ts`): a cue in that window fires once,
     late, at the resume — never during the pause. With L = 42 ms that window is at most about one frame.
   - If StruKture's message thread stalls (the page paused but the native side has not heard it), the native side keeps
     extrapolating for at most 1.5 s (stale); SHOTZ holds earlier, once `pushAgeMs` passes `pushHoldMs` (800 ms). Worst
     case in that rare stall: about r × (pushHoldMs + d + τ − L).
   - If the network stalls, TCP keeps the order: no later line overtakes the pause line, and after `stallMs` (250 ms)
     with no line SHOTZ holds. Worst case: about r × (stallMs + 50 ms − L).
   - Compare wave 10's timecode-only bound: a cue up to about 3 frames past a pause with Art-Net as the only source that
     can say "paused" (SHOTZ design S1.2, point 8).
2. **Stop wins inside the bridge stream.** Every stopped state, role change, `bye`, close, stall, push-age, delay or
   clock hold is a stopped reading at once; only a later `playing` line of the same stream restarts motion. A pending
   `playing` line is never a stop and never moves SHOTZ before its `monoSec`. Across the Timecode Follow's inputs,
   SHOTZ's own §9.1a rules decide; the stop tags of section 14 rule 4 tell them a lost source (`silent`) from a pause
   (`parked`) and a song this show does not know (`held`).
3. **Never a wrong cut.** Every line names the song by id and sha256. A `playing` or `paused` line names the song whose
   audio is in StruKture's clock: during a switch, and after a switch whose song never loaded (`incoming.failed`), the
   line is `loading`, which SHOTZ holds. SHOTZ checks both id and sha256 itself, and tells the same audio twice in the
   set apart by id (section 14 rule 6).
4. **A takeover is a locate, and exactly one computer is followed.** Four barriers: a held computer sends no
   `transport` at all (type); every `transport` line carries role, epoch and `claimsTerm` (field); the selector
   prefers a LIVE computer that claims a term, then the strictly highest epoch, and holds on a tie or between two that
   claim none (rule); BACKUP itself ends two LIVE within seconds. Every change of computer, session, epoch or
   connection is a new stream, so a fresh fit and a locate; SHOTZ's stream floor (D45) stops a re-fire. `fireFloor` is
   StruKture's engine position and only shown.
5. **StruKture never depends on SHOTZ.** Off by default; never connects out; no message moves StruKture; every inbound
   line is size-, depth-, type- and rate-checked before the page sees it; SHOTZ's traffic is never a BACKUP witness;
   with SHOTZ gone, the plugin's levels read 0 within 2 s and the show runs on.

**Unverified:** L, d and lag on the user's rig; whether a crashed StruKture process always resets its TCP connections;
Windows' minimum TCP retransmission time; whether the page's timers keep the 200 ms keep-alive on time while StruKture's
window is minimised and no music plays (if not, SHOTZ holds on `pushAgeMs`: the safe side). Checked in the code: while
StruKture hides its web view component (page load, reload, page error, boot timeout), the pushes stop and no status is
delivered (section 11.3).

## Appendix A — the golden example session

Exact pairing lines; every other value illustrative. Token `TEST-2345-6789-ABCD-EFGH` (tokenId `ac9544bf`), StruKture's
nonce `9f1c2a7e5b3d4c60`, BACKUP off, "Demo Song A" paused at 10 s, the fake SHOTZ the only client.

```
c2s {"v":1,"type":"hello","clientId":"fake-test","tokenId":"ac9544bf","clientNonce":"0a1b2c3d4e5f6071","app":"SHOTZ","version":"0.11.0","host":"FOH-SHOTZ","fake":true,"feed":true}
s2c {"v":1,"type":"error","code":"auth-challenge","nonce":"9f1c2a7e5b3d4c60","fatal":false}
c2s {"v":1,"type":"hello","clientId":"fake-test","tokenId":"ac9544bf","clientNonce":"0a1b2c3d4e5f6071","proof":"4891667be4392b39239002d53a9c8af049ce297f25a8d10f1730251a5442e5c6","t0":5123.456789,"app":"SHOTZ","version":"0.11.0","host":"FOH-SHOTZ","fake":true,"feed":true}
s2c {"v":1,"type":"welcome","protocol":1,"app":"StruKture","version":"0.50.0","build":"173","host":"FOH-A","project":"Tour 26","session":"5f2c9a1e","connection":1,"computerId":"3f1c9a2e7b5d4c60","feeder":true,"transportHz":20,"maxLineBytes":65536,"features":["transport","time","role","mirror","show","info","feed","status-in"],"serverProof":"32f62db48c305fcfffc16ba09227959853e3b87faea8de85760a741642f0c021","t0":5123.456789,"rxMono":91234.567891,"rxWall":1792500000.123456,"txMono":91234.567902,"txWall":1792500000.123467}
s2c {"v":1,"type":"role","role":"off","from":"off","epoch":0,"claimsTerm":true,"held":false,"serves":"transport","cause":"start","atMono":91200.000000,"designation":null,"peer":null,"fireFloor":null}
s2c {"v":1,"type":"show","rev":1,"name":"Tour 26","path":"D:/Shows/Tour 26.struk","dirty":false,"savedAtMs":1793628130000,"fps":"30","fpsRational":[30,1],"df":false,"tcLeadMs":40,"tcStop":"hold","active":"song_3f9c1a2b4d5e","songs":[{"id":"song_3f9c1a2b4d5e","sha256":"<hex64>","name":"Demo Song A","durationSec":214.36,"tcOffset":"01:00:00:00","tcOffsetSec":3600,"rev":0}]}
s2c {"v":1,"type":"info","feeder":{"host":"FOH-SHOTZ","version":"0.11.0","fake":true},"plugin":{"present":true,"on":true},"outputLatencyMs":null,"clients":1,"statusIn":{"lines":0,"msgs":0,"dropped":0,"notFeeder":0,"bad":0,"overCap":0}}
s2c {"v":1,"type":"transport","seq":1,"sentMono":91234.568000,"monoSec":91234.568000,"wallSec":1792500000.123565,"positionSec":10.000000000,"playing":false,"state":"paused","rate":1,"rateV":100,"durationSec":214.360000,"loop":null,"song":{"id":"song_3f9c1a2b4d5e","sha256":"<hex64>","name":"Demo Song A","setIndex":1},"incoming":null,"role":"off","epoch":0,"claimsTerm":true,"lagMs":0,"pushAgeMs":120,"reason":"connect"}
c2s {"v":1,"type":"time","id":1,"t0":5123.461000}
s2c {"v":1,"type":"time","id":1,"t0":5123.461000,"rxMono":91234.572100,"rxWall":1792500000.127665,"txMono":91234.572110,"txWall":1792500000.127675}
# StruKture: the operator presses play (output latency 42 ms: the target is heard 42 ms later)
s2c {"v":1,"type":"transport","seq":9,"sentMono":91236.000000,"monoSec":91236.042000,"wallSec":1792500001.597565,"positionSec":10.000000000,"playing":true,"state":"playing","rate":1,"rateV":100,"durationSec":214.360000,"loop":null,"song":{"id":"song_3f9c1a2b4d5e","sha256":"<hex64>","name":"Demo Song A","setIndex":1},"incoming":null,"role":"off","epoch":0,"claimsTerm":true,"lagMs":1.8,"pushAgeMs":0,"reason":"play"}
c2s {"v":1,"type":"status","seq":1,"msgs":[["/shotz/status/hello","SHOTZ","0.11.0",1,4242],["/shotz/status/state",1,"chase",1,0,0,1],["/shotz/status/program",3,16],["/shotz/status/cam/3",1]]}
c2s {"v":1,"type":"status","seq":2,"msgs":[["/shotz/status/cut",4,1,"12",12.5,4242],["/shotz/status/program",4,16],["/shotz/status/cam/3",0],["/shotz/status/cam/4",1]]}
# StruKture: the operator pauses at 14.2 s
s2c {"v":1,"type":"transport","seq":95,"sentMono":91240.243000,"monoSec":91240.243000,"wallSec":1792500005.840565,"positionSec":14.200000000,"playing":false,"state":"paused","rate":1,"rateV":100,"durationSec":214.360000,"loop":null,"song":{"id":"song_3f9c1a2b4d5e","sha256":"<hex64>","name":"Demo Song A","setIndex":1},"incoming":null,"role":"off","epoch":0,"claimsTerm":true,"lagMs":1.6,"pushAgeMs":0,"reason":"pause"}
c2s {"v":1,"type":"bye","reason":"closing SHOTZ"}
```

**A planned hand-over seen by one SHOTZ paired with both computers** (A = MAIN, LIVE at epoch 7; B = BACKUP, STANDBY):

```
A s2c {"v":1,"type":"transport",…,"role":"live","epoch":7,"claimsTerm":true,…,"reason":"tick"}   SHOTZ follows A
B s2c {"v":1,"type":"mirror",…,"role":"standby","epoch":7}                        shown only
A s2c {"v":1,"type":"role","role":"standby","from":"live","epoch":7,"claimsTerm":true,"held":true,"serves":"mirror","cause":"handover",…}
                                                                                   SHOTZ holds (stop 'silent')
A s2c {"v":1,"type":"mirror",…,"role":"standby","epoch":7}
B s2c {"v":1,"type":"role","role":"live","from":"standby","epoch":8,"claimsTerm":true,"held":false,"serves":"transport","cause":"handover",…,"fireFloor":{"songId":"song_3f9c1a2b4d5e","sec":63.2}}
B s2c {"v":1,"type":"transport",…,"positionSec":63.241,"playing":true,"role":"live","epoch":8,"claimsTerm":true,…,"reason":"role"}
                                                                                   SHOTZ follows B: a new stream, a locate;
                                                                                   its stream floor (D45) stops a re-fire;
                                                                                   fireFloor 63.2 s is only shown
```

## Appendix B — changes

- Draft 1 (2026-11-02): first version, written in SHOTZ for StruKture 0.49.1 at `9bd820e3`.
- Draft 2 (2026-11-02), after three reviews, before either app built anything (the Review notes below list every
  finding): `claimsTerm` on role and transport lines and the selector's switch-on rule; `listen` never reported; BACKUP
  off maps to epoch 0; the threads of the BACKUP callbacks; two seeds with a newer role change winning; `fireFloor` is
  information only; `incoming.failed` (a switch whose song never loads stays `loading`); `lagMs` may be null; `monoSec`
  for paused lines; the client's pending-line rule; the delay and clock holds; stop tags by cause (`silent` for a lost
  source); the feeder belongs to a `clientId` (inherit, reclaim, a fake never takes a real feed, replacement before
  `busy`); the epoch memory resets; the song rule for the same audio twice; whose `show` to trust; 1 s reconnects and
  `bye replaced`; `show` below transport changes in the send order; the loopback lockout; error and bye shapes; the
  golden session's `do` and `delivered` lines and new scenarios; the fake's `--serve` script options; wording and
  citations.

## Review notes (informative)

Draft 1 had three adversarial reviews (facts, safety, execution) against StruKture at `9bd820e3`. Every finding below
was checked in the code before it was applied; every `S:` reference touched for Draft 2 was read again there. "P2" is
`shotz-bridge-prompt.md`, "P1" `capture-opt-out-prompt.md`, "README" this folder's README. Findings that two reviews
raised are listed once, under the first.

**Facts review**

| # | Finding | Where it was fixed |
|---|---|---|
| F1 | `listen` never reaches the bridge (no role change, no hold); the switch-on text was wrong | Fix (a), reality documented: §1, §2, §8 (role table, rule 7), §13 "Switching BACKUP on", §18 `first-switch-on`; P2 §2.5, §5.3 "BACKUP's `listen`", §7, §13; README. The bridge keeps serving `transport` (role `off`) through `listen`, as the music goes on |
| F2 | A switch-on LIVE claims no term, but the selector trusted epochs | `claimsTerm` on role and transport lines: §1, §2, §8 (table, rules 1, 5), §9, §13, §14 rule 2, §18 (`switch-on-live`, `--live-at`), §20.4, Appendix A; P2 §2.5, §5.1, §5.2, §7, §9; README |
| F3 | The BACKUP callbacks also run on the message thread | §8 rule 4; P2 §5.2, §5.3 |
| F4 | BACKUP off: the role change carries the known epoch | §8 rule 6 (the exact sequence); P2 §5.2 (`setBackupState` maps `off` to 0), §5.3, §7; §18 `backup-off` |
| F5 | The copied page feed merges pushes of two actions | §9 "When it is sent"; P2 §6.2 (in-order queue, `pushSeq`, order test), §5.2 |
| F6 | "At most one transport line in the socket" ignores the send buffer | §8 rule 3 |
| F7 | The 5 s start retry is page-side | P2 §5.2 (native does not retry), §6.3 |
| F8 | No shutdown wiring | P2 §5.3 (member placement, listener id, alive flag, `stop("closing")`), §9 item 10; §18 `closing` |
| F9 | The seed after `start()` can overwrite a newer role change | §8 rule 5 (two seeds, the second only if no role change came); P2 §5.2 `seed`, §5.3; §18 `seed-after-role-change` |
| F10 | Port-list wording (9120 is StruKture's, 31004 missing, MCP and NETWORK VIEWER ports) | §3; P2 §5.1 `portProblem(port, inUse)`, §5.3, §6.1 |
| F11 | Citation and wording slips | §2 (epochs: `BACKUP_PROTOCOL.md:36`, `:187-200`); §13 (`backupSettings.ts:322` by analogy); §10.2 (Settings › TIMECODE); §11.3 (G1, G2, MIDI hold); P2 §9 ("every Unreal test"). The `:64-83` slip was in the writer's summary only |
| F12 | Commit subjects use ASCII ` - `; the Helpers copy step | P1 §5; P2 §11, §5.6 (the Unreal kit's step is `CMakeLists.txt:2391-2397`) |

**Safety review**

| # | Finding | Where it was fixed |
|---|---|---|
| S1 | A switch whose song never loads named the previous song over the new audio | The conservative option: the line stays `loading` with `incoming.failed` (SHOTZ holds) until the next switch; §9 (rows, states, change table), §16, §18 (`song-not-loaded`, `--serve`), §20.3; P2 §5.1, §5.2, §6.2 (the one intended difference from the Unreal feed; the parity test excludes it; its own test); README |
| S2 | Switch-on LIVE looks like a real term; the `listen` text | As F2 and F1. Two LIVE that both claim no term → hold, not "the designated MAIN wins": the flag can stay false on a computer BACKUP already settled as the show (no role change), and a MAIN switched on beside it would then be followed though BACKUP demotes it; holding resolves itself when the loser's role change arrives |
| S3 | `fireFloor` is an engine position; flooring by it suppresses cuts | Information only: §8 table, §13 step 4, §20.4, Appendix A; P2 §13; README (SHOTZ relies on its stream floor, D45) |
| S4 | The client mapping of a line whose `monoSec` is ahead was ambiguous | §14 rule 3 (pending until `monoSec`, never a future stamp, never a made-up stop); §9 (`monoSec` and `positionSec` rows for paused lines, "What a line means"); §20.1 early side; §18 SHOTZ-side cases (loop wrap, seek) |
| S5 | No hold on delivery delay or clock error | §14 rule 4 (`maxDelayMs` on the median of `lagMs + d`; clock warn and `maxClockErrMs`), rule 2; §7; §18 (`--check` bounds, `--serve --delay-ms`); §20.1; README |
| S6 | Stop tags conflicted with S1's `held` and D46 | §14 rule 4 (`silent` for a lost source, `held` for `loading` and song mismatches only); §13 step 2; §20.2; Appendix A |
| S7 | A reconnecting feeder lost the feed; shared `clientId`s flap | §5 step 4, §6 (feed per `clientId`, inherit, reclaim within 20 s, `clientId` per install), §10.4, §14 rule 9 (`bye replaced` stops reconnects), §16; P2 §5.2, §9 item 8; §18 scenarios |
| S8 | The epoch memory never reset | §14 rule 2 (per source; resets on all `off`, RESUME, restart; named in the hold) |
| S9 | `show` could delay a pause line; the socket buffer | §12 send order; §8 rule 3; P2 §5.2 |
| S10 | Page push coalescing | As F5 |
| S11 | No integrity after pairing; the lockout hit loopback | §17 states it plainly, and why a per-line MAC waits (MTC, Art-Net, LTC and OSC TIME from StruKture are unsigned too) as a later optional feature; loopback lockouts per `clientId`: §5, §17; P2 §5.2, §9 item 4. No MAC was added to protocol 1 |
| S12 | `stallMs` vs a lost segment; slow reconnects | §14 rule 4 (the trade-off stated; 250 kept for wired, 400 on Wi-Fi), rule 9 (1 s reconnects); §18 `--check` gap report. The default was not raised: a longer `stallMs` widens the pause bound of a real stall by as much |
| S13 | Song rule 6 held on the same audio twice | §14 rule 6 |
| S14 | Whose `show` to trust with BACKUP | §10.2, §14 rule 12; README |
| S15 | The "window visible" limit was overstated | §11.3 (the component's flag, not minimised); checked in the code that StruKture hides it on page load, reload, page error and boot timeout (`S:cpp/juce_app/src/MainComponent.cpp:1396-1489`), and that native call completions stop too; §20 "Unverified"; P2 §6.2 |

**Execution review**

| # | Finding | Where it was fixed |
|---|---|---|
| E1 | "Refuse a moved SHOTZ port" contradicted the one Unreal-side edit | Bullet dropped; a moved port is checked on the SHOTZ side only: §3; P2 §4, §6.1, §13 |
| E2 | Shutdown path | As F8 |
| E3 | The golden format had no SHOTZ actions or delivery checks | §18 (`do` vocabulary with args, `delivered` lines, client replayers skip both, new scenarios); P2 §9, §10 |
| E4 | Replacement vs `busy`; inheriting the feed; a fake's `takeFeed` | As S7: §5 step 4, §6 rules 3–4 |
| E5 | Page push merging | As F5 |
| E6 | Seed race | As F9 |
| E7 | The `unrealPortProblem` line's knock-on effects; the test-file count | P2 §6.1 (listed as intended; `backupProtocol.test.ts` rows for 47961 and 47970 allowed), §9, §13 |
| E8 | The fake's client mode was in no milestone; the two-process hand-over | §18 `--serve` wall-clock script (`--play-at`, `--handover-at`, `--crash-at`, `--live-at`); P2 §10, §12 M1 (client mode and `--check`), M3 |
| E9 | M2 needs Cole at the computer | P2 header, §12 M2; README "Before you paste" |
| E10 | Reading the protocol from outside the repo; worktree advice | P2 header and §3 (stop and ask if unreadable); P1 §5, §6; P2 §11, §13; README |
| E11 | Clock units, error and bye shapes, `lagMs` unknown, the example's `monoSec` | §7 (`t0` in seconds, pings over the limit), §11.1 (`offsetMs` example recomputed), §15 (line shapes), §9 (`lagMs` null; the example's `monoSec` = `sentMono`) |
| E12 | The new tab: STANDBY policy, header text, MCP keys, BACKUP note | P2 §6.4 (`STANDBY_OPEN_TABS`, `SettingsOverlay.tsx:434`, not in MCP's keys by decision 10, the `backupSettings.ts:322` note and a guide line; `OutputGate.h` untouched, P2 §4) |
| E13 | The README left out what Cole needs before starting; the deaf-veto trade-off | README "Before you paste", "Worth knowing now" |
