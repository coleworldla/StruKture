# BACKUP protocol 1 (StruKture 0.43.0)

How two StruKtures run one show: one LIVE, sending every output; one STANDBY, copying the show, following the transport with every output held, and taking over when the LIVE one goes quiet. This file is the wire between the two computers' native peers (`cpp/juce_app/src/backup/`), for StruKture's builders and for `backup_fake.py`, the pretend StruKture that ships beside it in `Helpers\backup`. The user-facing words are in the USER GUIDE's BACKUP chapter; the page ↔ native seam is summarised in section 14.

Sections 2 to 12 are normative: `BackupPeer` / `BackupWire` / `BackupLiveness` / `BackupFiles`, the fake and the tests implement exactly them. Addresses below are examples (`192.168.1.x`, `169.254.x.y`); tokens, ids and hashes are illustrative except in section 4.4 and the golden session (`scripts/tests/backup_session.jsonl`), which StruKture's own code checks.

Words: each computer is **designated** MAIN or BACKUP (fixed, per computer, backup.json); at run time each **role** is LIVE or STANDBY (or `boot` while finding the other, `ambiguous` when nobody can be sure, `listen` for the 3 s a first switch-on listens, `off`). The UI never says MIRROR.

| | |
|---|---|
| 1–3 | [At a glance](#1-at-a-glance) · [Ports, paths, threads](#2-ports-paths-threads) · [The beacon](#3-the-beacon) |
| 4–6 | [Pairing](#4-pairing) · [The MAC tail, sessions, sequences](#5-the-mac-tail-sessions-sequences) · [The heartbeat](#6-the-heartbeat) |
| 7–9 | [TCP lines](#7-tcp-lines-after-pairing) · [Clock and epochs](#8-clock-and-epochs) · [The watch, the vetoes, arming](#9-the-watch-the-vetoes-arming) |
| 10–12 | [Takeover, demotion, hand-over](#10-takeover-demotion-hand-over) · [Boot](#11-boot-and-switching-backup-on) · [Files](#12-files) |
| 13–16 | [backup.json](#13-backupjson) · [The page seam](#14-the-page-seam) · [Events](#15-events-the-log) · [The fake, the tests](#16-the-fake-and-the-tests) |

## 1. At a glance

```
 MAIN (designated)                                              BACKUP (designated)
 +--------------------------------------+                       +--------------------------------------+
 | LIVE: every output open              |                       | STANDBY: every output held (G1-G5)   |
 |                                      |-- beacon, UDP 47959 ->| discovery: "a StruKture, this token" |
 | TCP 47950 listener                   |<- dial, pair ---------| the designated BACKUP always dials   |
 |   hello > challenge > proof > welcome|                       |                                      |
 | heartbeat 20 Hz, every path          |<-- UDP 47959, MAC'd ->| heartbeat 20 Hz, every path          |
 | table, parts, live, manifest, files  |--- TCP lines, MAC'd ->| the copy, the live state, the files  |
 |                                      |<-- ready, applied ----| readiness, IN SYNC, ARMED            |
 +--------------------------------------+                       +--------------------------------------+
   quiet 3 s on every path (and TCP) + armed + no veto  ->  the STANDBY takes over at a newer term
```

- The **designated MAIN listens, the designated BACKUP dials**, whoever is LIVE. One pair only.
- The token never travels: each computer proves it holds it (HMAC-SHA256, its own domain `strukture-backup-1|`).
- Liveness is UDP heartbeats on **every path** (the show network, a direct cable on a second adapter); a takeover needs every path and the TCP session quiet.
- **Epochs** name the LIVE computer: MAIN odd, BACKUP even. A newer term fences the older at once; nothing flips back by itself.

## 2. Ports, paths, threads

| Thing | Value |
|---|---|
| TCP | `tcpPort`, 47950 by default. The designated MAIN listens on its path adapters' addresses and 127.0.0.1 (every adapter with `iface: "all"`); a port another program answers on is refused (`port-in-use`). Every 10 s a path adapter's new address (DHCP) gets a listener too; an adapter picked by hand is followed by its name. |
| UDP | `udpPort`, 47959 by default (the page sets it 9 above the TCP port; both are advertised). One socket on `0.0.0.0:udpPort`: everything in, beacons and heartbeats received there. A port another program holds is `port-in-use` (an exclusive test bind first: Windows would let a second socket share it). What goes out leaves by its path adapter: one send socket bound to each path adapter's address (Windows sends from a bound address by that adapter only). |
| Dial | The designated BACKUP dials `peerAddress` (`host` or `host:tcpPort`) when set, else the addresses of the MAIN's beacon that carries this token's id (same subnet first). Backoff 0.5, 1, 2, 4 s, then every 4 s; each try takes the next address (a dead path is replaced by a live one). |
| Paths | A path = one of this computer's path adapters + a peer address in its subnet: **every** such pair, so two adapters or two addresses in one subnet (a link-local show network and a link-local cable) are two paths, each sent from its own adapter — which of them reach the peer, the receipts say. A path that delivered nothing in the 10 s after it was planned (a cross pair: the show adapter to the peer's cable address) is **unused**: it is not in `status.peer.paths` (never shown QUIET) and carries one heartbeat every 30 s; the first that delivers makes it a path like any other. Never unused: a path from an adapter Windows calls Public through which no heartbeat has come since it went Public (the firewall's, not a cross pair) — it stays in `status.peer.paths`, QUIET, so the Public warning names the adapter. Each status path names its adapter (`adapter`: the name `publicAdapters` gives it, `"routed"` on a routed path — whose `local` is `""` — and `"this computer"` on the fake's 127.0.0.1). `status.publicAdapters` lists the path adapters (the iface rule) Windows calls Public, by name. The page names a Public adapter only while none of its own paths is OK **and** another path is (the other computer heard): heard on no path, the Public one is not blamed — SHOW CHECK's `backup-not-paired` names a Public network as a possible cause instead. The peer's addresses are its hello's / welcome's `addr`, then every `addr` line (section 7: a cable that comes up after pairing becomes a path at once), and the source of every datagram the session's key opens (section 5: a cable whose `addr` line is not through yet). The session's TCP address that no adapter's subnet holds (Allow routed computers, a typed address) is a path the system routes; 127.0.0.1 is the fake on this computer. Path adapters: `iface: "wired"` (every up `ethernet` adapter, link-local included), `"all"`, or one IPv4 (followed by `ifaceName`). Wi-Fi and VPNs are paths only when picked: a computer that left the show network must not be kept alive by them. |
| Start | A port that fails at start (an old instance still closing) is said (`listenError`, `listenCode`, one `listen-failed` each time the state changes — failed, listening, failed again — never at every retry) and tried again every 5 s; the boot decision runs all the same. BACKUP off clears the listen state (nothing listens), so a switch-on that finds the port still taken says it again. |
| Threads | **peer** (high priority, 5–10 ms): UDP, heartbeats, beacon, the watch, roles, timers, the inbox. **net**: accept or dial, the handshake, the session's lines. **files** (low): hashing, paced sends, destination checks. **reaper**: joins a stopped service so `stop()` returns in < 50 ms. Never the message thread or an audio callback. |
| Locks | One mutex for the peer's state, never held across a socket call, a file read or write, a JSON parse or a seam. Every gate move, role change and inbox message is an effect run in the order decided, with no lock held (native-first: the gate moves, then the role, then the page hears it). |

## 3. The beacon

One JSON datagram, unauthenticated, every 1 s while unpaired and 1.5 s once paired (+ up to 100 ms jitter: a paired beacon always lands inside `main-heard`'s 2 s), to each path adapter's directed broadcast on `udpPort`, sent from that adapter:

```json
{"t":"beacon","app":"StruKture","proto":1,"ver":"0.43.0","build":"160","sch":9,"anv":1,"ev":"strukture.eval.3",
 "lf":"strukture.lanes.1","peer":"5f2c9a0e7d1b3c46","host":"MAIN-COMPUTER","des":"MAIN","tok":"109fa534",
 "tcp":47950,"udp":47959,"addr":[["192.168.1.20",24],["169.254.10.1",16]],"all":["192.168.1.20","169.254.10.1","10.0.0.7"],
 "role":"live","e":7,"seq":42}
```

- Never the token: `tok` is its id (section 4). `sch`/`anv`/`ev`/`lf` are `null` until the page reported them.
- `addr`: the path adapters (where heartbeats may go); `all`: every IPv4 of the sender — its traffic from any of them (Wi-Fi left off the paths too) is its own, never an independent witness (section 9.2).
- A beacon only shows "a StruKture with this token" and its versions, gives the dial addresses, and counts as the peer heard for the `main-heard` veto. It never starts, ends or arms anything — with one exception in the safe direction: at boot, the **paired** peer's beacon saying `role: "live"` keeps this computer STANDBY.
- A beacon with another token from the other designation: event `refused-token` (once per computer and token). A first switch-on listening 3 s for a MAIN (section 11) counts any MAIN's beacon.
- Beacons are never filtered by path (X30). A datagram of this session from an address the peer has not named is checked like any other: the session's key opens it, so it is the peer's, and its address is the peer's from then on (a direct cable whose `addr` line has not come through yet).

## 4. Pairing

`K` = the normalised 20-character token (Crockford base 32, no I L O U; `O` reads 0, `I` and `L` read 1, `-` `_` and blanks dropped). Every HMAC below is HMAC-SHA256 over the message's UTF-8, keyed with `K`'s ASCII bytes, as 64 lowercase hex.

```
tokenId     = HMAC(K, "strukture-backup-1|id")[0:8]
1 BACKUP -> {"v":1,"t":"hello","peer":cid,"host":..,"des":"BACKUP","tok":tokenId,"cn":clientNonce,"tcp":..,"udp":..,
             "addr":[[ip,prefix],..],"all":[ip,..],"vers":{"proto":1,"ver":..,"build":..,"sch":..,"anv":..,"ev":..,"lf":..},
             "e":epoch,"r":role}
2 <- MAIN   {"v":1,"t":"challenge","n":nonce,"peer":sid}
          | {"v":1,"t":"error","code":"auth"|"auth-wait"|"auth-network"|"designation"|"busy"|"other-pair"|"version-proto",
             "message":..,"retryAfterSec":..,"fatal":true}
3 BACKUP -> {"v":1,"t":"proof","p":HMAC(K,"strukture-backup-1|client|"+cid+"|"+sid+"|"+nonce+"|"+clientNonce),"t0":clientMono}
4 <- MAIN   {"v":1,"t":"welcome","sp":HMAC(K,"strukture-backup-1|server|"+sid+"|"+cid+"|"+clientNonce+"|"+nonce),
             "session":"<8 hex>","peer":sid,"host":..,"des":"MAIN","tcp":..,"udp":..,"addr":[..],"all":[..],"vers":{..},"e":..,"r":..,
             "show":showId,"rev":..,"t0":(the proof's),"rxMono":..,"txMono":..}
sessionKey  = HMAC(K, "strukture-backup-1|session|"+session+"|"+clientNonce+"|"+nonce)   (64 hex, both sides)
```

`cid` and `sid` are the two computers' peer ids (16 hex, made once, backup.json `peerId`); the challenge names `sid` so a BACKUP that dialled a typed address can prove itself. The BACKUP checks `sp` (mutual) and that the welcome's `peer` is the challenge's.

### 4.1 Refusals (fatal; the connection closes)

| Code | When | Event (each address and code said once in 10 min) |
|---|---|---|
| `auth-network` | the network rule refuses the address (not in the adapter's subnet, Allow routed computers off) | `refused-network` (on the BACKUP) |
| `auth-wait` | 5 bad tokens or proofs from one address in 60 s: it waits 60 s (`retryAfterSec`) | `lockout` |
| `version-proto` | `v` or `vers.proto` is not 1 | `compat-refused` |
| `auth` | another token id, or a wrong proof (counts toward the lockout); a hello that is not one | `refused-token` |
| `designation` | both computers have the same designation | `refused-designation` |
| `other-pair` | this computer is paired (`paired.peerId`) with another computer | `refused-busy` |
| `busy` | the paired peer's id again while its session is up | `refused-busy` |

Deadlines: the hello 2 s after the accept, the proof 2 s after the challenge; pre-auth lines ≤ 64 KiB and 32 deep; at most 2 pending connections an address and 16 in all (the oldest goes). A version mismatch below the protocol pairs and is refused for copying (section 9.4).

### 4.2 After the welcome

Both write `paired = {peerId, host}` to backup.json and log `paired`. The session's first lines: `versions` (when the page has reported them), `role`, `addr`; the BACKUP's clock ping; a STANDBY's `have`; a LIVE computer's `table`, its latest `live` and `manifest`.

### 4.3 The session outlives a dropped TCP connection

The session key stays until a new pairing replaces it: heartbeats go on over UDP while the BACKUP dials again, so a TCP hiccup is never a takeover. A new pairing makes a new session; datagrams of the old one are dropped (counted, `rejected.session`).

### 4.4 Test vectors

`K = TEST23456789ABCDEFGH` (the token `TEST-2345-6789-ABCD-EFGH`), `cid = 5f2c9a0e7d1b3c46`, `sid = a01b2c3d4e5f6071`, `nonce = 9f1c2a7e5b3d4c60`, `clientNonce = 0a1b2c3d4e5f6071`, `session = 1a2b3c4d`:

| | |
|---|---|
| tokenId | `109fa534` (the UNREAL BRIDGE's id of the same token is `260fd394`: the domains never meet) |
| client proof | `c08828f3705045634a3e421850500a6cd7024aba8af785ff2e81f78c45121d04` |
| server proof | `e77d46cac94e728f390f9206403d43d34d6fd91fd890a0da0dcc37e335df137c` |
| session key | `8b4dd7c116032806afefd7ce6d20474548172f6ceafc55c6015bfab21c73bb01` |
| tcp MAC of `{"t":"role","e":7,"r":"live","cause":"boot","sid":"1a2b3c4d","s":1}` | `c6958d7bbfe0289d` |
| udp MAC of `{"t":"hb","sid":"1a2b3c4d","s":5}` | `8fe3a54ade09d417` |

## 5. The MAC tail, sessions, sequences

- Every datagram (heartbeat, `bye`) and every TCP line after the welcome — except `fd` file chunks — is a JSON object carrying `"sid":<session>` and `"s":<seq>`, ending in a MAC tail. The sender writes the text without `m` (ending in `}`), computes `m = HMAC(sessionKey, "strukture-backup-1|" + ch + "|" + text)[0:16]` with `ch` = `udp` | `tcp`, and sends the text with its last `}` replaced by `,"m":"<16 hex>"}`. The key is the session key's 64 hex as ASCII.
- The receiver checks that the message ends in exactly that 24-character tail, strips it, puts `}` back, recomputes and compares in constant time. The text is never re-serialised: field order and number formats are the sender's.
- **Datagrams:** one sequence per sender per session across every path; the receiver keeps one 128-wide window per session (not per path). A sequence already seen or below the window is dropped and never refreshes anything; reordering across paths inside the window is accepted. A path is alive by the receipt time of a datagram that was new in the window on it.
- **TCP:** `s` strictly +1 per direction. A gap, a bad MAC or another `sid` closes the session (the BACKUP dials again).
- Dropped and counted (`status.rejected {mac, replay, session, size, json}`): a bad MAC, another session, a replay, a datagram over 1400 bytes, bad JSON. One `rejected {n, why}` event a minute at most. A datagram from a peer address with another session counts only for the `main-heard` veto. A fresh datagram this session's key opens is the peer's from whatever address it came: that address is learnt (a peer address and a path address), never refused.

## 6. The heartbeat

Every 50 ms from the peer thread on every path, and at once on a role, watch or arm change; ≤ 1000 bytes with its tail:

```json
{"t":"hb","sid":"a1b2c3d4","s":18342,"mono":12345.678901,"e":7,"r":"live","w":"ok","ar":0,"is":0,"show":"9c1e22aa04f1b7c3",
 "rev":482,"ap":0,"pg":{"age":21,"bz":"","bzs":0,"hz":59.8,"hid":0,"str":1,"pl":1},
 "tp":{"s":"song_5b596c8e1f2a","sw":"","nx":"song_8a0b1c2d3e4f","pl":1,"p":81.234512,"g":81.276003,"h":0,"r":1,"rv":100,
       "lo":0,"la":null,"lb":null,"d":214.1,"rd":1,"at":12345.671002},
 "lv":17,"sn":1,"hy":42,"hd":0,"pa":"192.168.1.21","m":"0123456789abcdef"}
```

| Field | Meaning |
|---|---|
| `mono` | the sender's native steady clock at send (s) |
| `e`, `r` | the epoch the sender knows; its role `live` \| `standby` \| `boot` \| `ambiguous` |
| `w` | the sender's watch (section 9) |
| `ar`, `is` | the sender, a STANDBY, is armed / IN SYNC |
| `show`, `rev`, `ap` | the show this computer's page holds (`""` with none, X2), its revision; a STANDBY's `ap` is the revision its page applied |
| `pg` | the sender's page: `age` ms since it last pushed (native measures it: a frozen page grows it), busy kind `bz` (`""` \| `load` \| `project`) and `bzs` ms, frame rate `hz`, hidden after an error `hid`, ROUTING streaming `str`, playing `pl` |
| `tp` | LIVE only: song `s`, switching `sw`, next `nx`, playing `pl`, heard position `p`, engine position `g`, hold `h`, rate `r`, TEMPO % `rv`, loop `lo`/`la`/`lb`, duration `d`, ready `rd`, and `at`: the reading's time on the sender's clock (the page's own stamp when it is −5 ms…2.5 s old, else its receipt) |
| `lv` | the live-state version (its body rides TCP `live`) |
| `sn` | LIVE only: its show adapters are up — `1`, `0`, or `null` with none yet (section 9.3) |
| `hy` | ms since the sender last heard a valid heartbeat from the receiver |
| `hd` | the sender's gate is held |
| `so` | only while it is so (absent otherwise): the sender went LIVE by a switch-on and has not heard this computer yet — its LIVE claims no term (section 11) |
| `pa` | the address this datagram was sent to: the receiver's own address on the path. With the source address (the sender's adapter: each path sends from its own) it names the path a receipt keeps alive; a routed path's way back is the system's |

## 7. TCP lines after pairing

JSON lines with the MAC tail, ≤ 4 MiB, 32 deep. Queue order: 1 `time`/`timeReply`; 2 control (`clock`, `versions`, `addr`, `role`, `takeover`, `handover*`, `bye`, `request`, `applied`, `have`, `fileGet`, `fileErr`, `error`); then the latest-wins slots `live` and `ready`; then the ordered part stream (`table`, `part*`, `manifest`); then files (`fileBegin`, `fd`, `fileEnd`). The LIVE side hands parts (and the `table` after the parts it describes) to the session while its part stream holds less than 4 MiB, so a big show never queues past the cut. Over 24 MiB queued: the session closes. A session silent 20 s closes.

| `t` | Direction | Fields |
|---|---|---|
| `time` / `timeReply` | BACKUP → MAIN every 2 s / back | `{t0}` / `{t0, rxMono, txMono}` (`txMono` stamped as the line goes) |
| `clock` | BACKUP → MAIN | `{offsetMs, rttMs}`: the MAIN uses `−offset` |
| `versions` | both | `{proto, ver, build, sch, anv, ev, lf}` |
| `addr` | both, after pairing and whenever this computer's adapters change | `{addr: [[ip, prefix], ..], all: [ip, ..]}` as in the hello: the receiver's paths and peer addresses follow it (a direct cable plugged in after pairing, a DHCP move) |
| `role` | both | `{e, r, cause, so?}` (`so` as in the heartbeat; the hello and the welcome carry it too) |
| `takeover` | new LIVE → old | `{e, cause}` (`forced`: one zero frame, no tail) |
| `handover` / `handoverAck` / `handoverAbort` | section 10.3 | |
| `bye` | both | `{reason: "quit" \| "backup-off" \| "token-changed" \| "designation", e, wasLive}` — also as 3 datagrams 20 ms apart on every path |
| `live` | LIVE → STANDBY, latest wins | `{lv, state}` (the page's `BackupLiveState`) |
| `table` | LIVE → STANDBY, on a publish and every 5 s | `{show, rev, hashes: {key: hash}}` |
| `partBegin` / `partData` / `partEnd` | LIVE → STANDBY | `{show, rev, key, hash, bytes, n}` / `{key, rev, i, data}` (≤ 48 KiB of UTF-8, cut on a code point) / `{key, rev, hash, full}` |
| `request` | STANDBY → LIVE | `{kind: "parts", keys}` \| `{kind: "full"}` \| `{kind: "manifest"}`: parts the LIVE native keeps go at once, the rest asks its page |
| `applied` | STANDBY → LIVE | `{parts: [{key, rev, hash, ok, error?}]}` |
| `have` | STANDBY → LIVE after pairing | `{show, parts: {key: hash}}`: the LIVE side sends every part whose hash differs (all of them, `full`, for another show) |
| `manifest` | LIVE → STANDBY | `{show, songs: [{id, sha, title, channel?, files: [{kind, rel, size, sha256}]}]}` |
| `fileGet` / `fileBegin` / `fd` / `fileEnd` / `fileErr` | section 12 | |
| `ready` | STANDBY → LIVE, latest wins | the STANDBY page's readiness (`StandbyReadiness`): the LIVE status shows it as `peer.readiness` |

## 8. Clock and epochs

**Clock.** The BACKUP sends `time` every 2 s (and at once after pairing); the minimum-RTT sample of the last 8 gives `offset = MAIN mono − BACKUP mono`; it sends `clock` so the MAIN uses the opposite. The welcome's stamps are the first sample. Every stamp that crosses (`tp.at`, a hand-over's instants) is converted with it.

**Epochs.**

```
term(e) = e >> 1        holder(e) = e odd ? MAIN : BACKUP        (0: no term yet)
nextEpoch(known, who) = ((term(known) + 1) << 1) | (who == MAIN ? 1 : 0)
```

- `known` = the highest epoch this computer heard or held (backup.json `epoch`, never decreasing; both copies are read, the higher wins).
- Takeovers, hand-overs and TAKE OVER ANYWAY use `nextEpoch(known, self)`. A blind boot claims only its **stored** epoch (0 → 1).
- An authenticated heartbeat `r: "live"`, or a `role` / `takeover` line, at `E > known` held by the peer: `known = E` (written) and a LIVE computer demotes at once (`fenced`, one DMX zero frame). A hand-over's epochs are proposals and never fence (X14).
- TAKE OVER and RECLAIM in one term: `2t + 2` against `2t + 3` — the MAIN wins by arithmetic.
- A peer LIVE at `e < known` is stale (a LIVE computer says `stale-live`: the peer stands down when it hears this one). Two LIVE at one epoch (a link that came back): the designated BACKUP stands down (`twoLive`), the MAIN stays LIVE — never both.
- A computer LIVE by a switch-on (`so`, section 11) claims no term: its LIVE fences nothing and never counts as two LIVE at one term; its epoch is adopted like a STANDBY's.
- The page hears a LIVE computer's epoch as the one it went LIVE at (`beat`, `role`, `status.epoch`): a newer epoch it learns while LIVE — from a computer that stood down for it — is the wire's alone, so no epoch-only change reaches a LIVE page.

## 9. The watch, the vetoes, arming

### 9.1 The watch (on the STANDBY, native receipt times)

```
floor     = max(lastLiveAt, lastTcpAt, stallFloor, armedAt + 5 s, sessionAt + 5 s)
fresh     = a heartbeat within 250 ms
pageAge   = hb.pg.age + (now - its receipt)
notBusy   = hb.pg.bz == "" || hb.pg.bzs + pageAge >= 10 s                       (X8: a page that hangs while busy stops counting)
page      = fresh && (playing || streaming) && notBusy          -> pageAge
showLost  = fresh && hb.show == "" && notBusy && it played within 5 s before the show went  -> since the show went
link      = fresh && sn:1 was seen while armed && hb.sn == 0     -> since sn went 0
quiet     = now - floor
the cause that stood longest; limit 3 s each
```

| ms of the cause | watch | |
|---|---|---|
| < 250 | `ok` | the page follower follows |
| 250 – 1000 | `late` | the follower freewheels (no seek on stale data) |
| 1000 – 3000 | `quiet` | countdown; the page pre-arms |
| ≥ 3000, never heard LIVE or not armed | `unarmed` | no takeover (event `not-taking-over`) |
| ≥ 3000, armed, cause `quiet`, a veto | `vetoed` | no takeover; re-evaluated every pass — the moment the veto clears, the takeover |
| ≥ 3000, armed, otherwise | `due` | the takeover (section 10.1); latched: nothing reverts by itself |

Guards: **self-stall** (the loop wakes > 500 ms late: it drains every socket first, then the quiet clock restarts there); **start grace** 5 s after a session starts or after arming (no decision); **self-health** (the STANDBY's own page silent 3 s suspends arming until it pushed 2 s without a gap); **busy grace** above. A valid heartbeat before 3 s: event `peer-back`, nothing changes on either computer. A `bye` with `backup-off` (or a token or designation change) stops the watch until the peer is heard LIVE again.

### 9.2 Witness vetoes (the `quiet` cause only)

Sampled every 100 ms from the host (`witness()`): DJ Link devices (a StruKture's own keep-alive marked `djlink-strukture`), the Art-Net timecode sender, OSC senders — each by address and newest packet — plus the paired peer's beacon. Ableton Link is never a witness. The peer's addresses are every address it named (`addr` and `all` of its hello, `addr` lines and beacons) and the session's.

| Veto | Rule |
|---|---|
| `main-heard` | a source at one of the peer's addresses (its DJ Link keep-alive too) heard within 2 s, or a datagram of another session from one: only the link between the two is down |
| `adapter-down` | none of the adapters that carried a path in the last 60 s is up (by address or name) |
| `public` | a path adapter's Windows category is Public now, was not when this computer armed, and no heartbeat came on a path from it since it went Public (a firewall rule that allows public networks blocks nothing). The page's SHOW CHECK and Settings › BACKUP › Listening name it while the peer is heard on another path or through the TCP session within the limit [0.45.0] |
| `deaf` | a source **independent of the MAIN** (X17: never one of its addresses, never a beacon, never a StruKture's own DJ Link keep-alive) was heard in the 60 s before the quiet began, and none in the last 3 s |

A MAIN that dies sends nothing more: by the decision (3 s after its last heartbeat) every packet of it is ≥ 3 s old, so `main-heard` (2 s) cannot block a real death. A rig with no witness at all decides on `adapter-down` and `public` only.

### 9.3 The link cause: `sn`

On the LIVE computer the **show adapters** are the adapters (by id, else name, for the whole LIVE term) whose subnet held an address it sent show output to (OSC destinations, DMX targets, the Art-Net timecode output host, the DJ Link interface — `showTargets()`) or heard an independent witness from; link-local counts; never an address of the peer's (an OSC route to the other StruKture over a cable of its own makes no show adapter of that cable: pulled, it would read `sn: 0` while the show network still carries the heartbeats). Show adapters go **by subnet alone** — no route is asked: every adapter whose subnet holds such an address is one, a Wi-Fi or a VPN there and a direct cable there alike. A direct cable that shares the show network's subnet (both link-local) is therefore a show adapter too: with the show cable pulled it keeps `sn: 1`, its heartbeats go on over the cable and nothing takes over — the safe way, never a false takeover of a MAIN that may still send the show (TAKE OVER by hand; SHOW CHECK). A direct cable on fixed addresses in a subnet of its own holds no show address, so there a pulled show cable reads `sn: 0`. `sn` = `null` while none, `1` while one is up, else `0`. On the STANDBY `sn: 0` for 3 s with heartbeats still arriving — after `sn: 1` was seen while armed — is the `link` cause (a direct cable keeps the heartbeats alive while the MAIN's show cable is out). `null` never is.

### 9.4 Versions, IN SYNC, arming

- **Versions** (D12): the protocol, `PROJECT_SCHEMA`, `AN_CACHE_V`, `EVALUATOR_VERSION` or `LANES_FEED_SCHEMA` differ → `refused` (nothing copied, never armed, `compat-refused` on both); only the app version or build → `warn` (`compat-warn`); either page not reported yet → `unknown`.
- **IN SYNC** (computed natively on the STANDBY): the session up, versions not refused, the peer LIVE, `hb.show` = the STANDBY page's `ready.showId` (not empty), `ready.appliedRev == hb.rev` (or the revision changed < 2 s ago), `ready.complete`, `ready.locked`, and its own page pushing.
- **ARMED** after IN SYNC for 10 s without a break; then kept for the app run except: the LIVE show changes (another non-empty id than the last one it held — through `""` too: File › New then another show), a version refusal, BACKUP off, a new token, a role change; self-health suspends it. A revision lag after arming warns but does not disarm. The LIVE computer writes the peer's armed bit to backup.json (`peerArmedAtLastBeat`, at most once a second; at once when the STANDBY says `bye`): its own blind boot reads it. A STANDBY that said `bye` is armed no more (a heartbeat it sent before is no word); `status.peer.heard` and `armed` read only what arrived within 3 s — a session a dead peer never closed is no word of it.

## 10. Takeover, demotion, hand-over

### 10.1 Takeover (quiet, page, showLost, link, bye; TAKE OVER ANYWAY)

On the STANDBY's peer thread: `e' = nextEpoch(known, self)` written to backup.json; role LIVE; the gate opens (every hold); the role change reaches the page (its promote steps); `takeover {e', cause}` on TCP if up; heartbeats at once at `e'`; event `took-over` (and `took-over-not-ready` when the page's current song is not ready). `bye quit` from the LIVE peer at the current epoch: an armed STANDBY takes over at once (no veto, it said so); unarmed: `not-taking-over`. TAKE OVER ANYWAY (`takeOver({force:true})`): LIVE at once, `takeover {e', cause: "forced"}`, event `forced`. With nobody LIVE (the peer heard STANDBY), a plain TAKE OVER goes LIVE at once the same way.

### 10.2 Demotion

On a newer term held by the peer (`fenced`), a `takeover` line, two LIVE in one term, or at a hand-over's T: every path held at once — a scheduled hand-over keeps DMX open 11 s (the tail: the same DMX as the new LIVE computer's, then one zero frame), any other demotion sends one DMX zero frame now — then the role change (the page's demote steps), backup.json `lastRole`, event `taken-over` (`two-live`; a hand-over says `handover-done` once the new LIVE computer is heard). The WebView mute follows 50 ms later (the host's roles).

### 10.3 TAKE OVER / RECLAIM: the hand-over

Pressed on the STANDBY X (RECLAIM on the designated MAIN); Y is LIVE at `e`.

0. Preconditions on X: the session up; X IN SYNC; one show; versions not refused; `ready.transportErrMs` within 20 ms; Y not switching songs. A failure answers `{ok:false, code, reason}` (`no-session`, `not-in-sync`, `show`, `versions`, `transport`, `switching`, `busy`, `live`, `off`) and the UI offers TAKE OVER ANYWAY.
1. X → Y: `handover {e: nextEpoch(known, X), atPeerMono: T_Y, atSelfMono: T_X, show}`, `T_X = now + 300 ms`, `T_Y = T_X + offset`.
2. Y (LIVE, `e' > known`, same show, none pending, `T_Y − now` in 100…1000 ms) answers `handoverAck {e', ok:true, engPos, songId}` — `engPos` its engine position at `T_Y` from its last push — or `{e', ok:false, reason}` (`not-live`, `stale`, `busy`, `show`, `clock`). No ack at X in 250 ms: `handoverAbort {e'}`, event `handover-failed {why: "no-ack"}`, nothing changed.
3. Both pages hear `handover {phase: "scheduled", side, atMono, epoch}` (X's carries the fire floor `{songId, sec: engPos}`).
4. At `T_Y` Y demotes (cause `handover`, DMX tail 11 s).
5. At `T_X + 20 ms` X goes LIVE at `e'` with the fire floor in its role change.
6. `handover-done` on both (Y when it hears X LIVE at `e'`); `lastReclaim` when the MAIN reclaimed.
7. Y has not heard X LIVE at `e'` by `T_Y + 3 s`: Y takes the show back at `nextEpoch(e', Y)` (`handoverFailed`, event `handover-fallback`). A `handoverAbort` that reaches Y after it demoted at `T_Y` (X's ack came late) takes the show back the same way at once.

## 11. Boot and switching BACKUP on

At boot (backup.json says BACKUP is on) the gate is held from the host's first member; the peer starts in role `boot` and decides within 5 s:

| Heard | Designation | Decision |
|---|---|---|
| an authenticated peer LIVE, or the paired peer's beacon `role: "live"` | either | STANDBY (its epoch adopted when authenticated) |
| an authenticated peer STANDBY / BOOT / AMBIGUOUS | MAIN | LIVE at `nextEpoch(known, MAIN)` |
| an authenticated peer STANDBY / BOOT | BACKUP | STANDBY, unarmed |
| nothing in 5 s | BACKUP | STANDBY, unarmed (a BACKUP booted first never takes over at soundcheck) |
| nothing in 5 s | MAIN, and: the last exit was `first`, or `clean` not as STANDBY and without a `bye` to an armed BACKUP, or `unclean*` with the peer not armed; the stored term is the MAIN's (or 0), or this MAIN ran the show in it (backup.json `liveEpoch` = the stored epoch, which BACKUP off keeps: a switch-on at a term the BACKUP held that the BACKUP's first word settled, or a newer term learnt from a BACKUP that stood by for it — section 13). A path adapter on Public holds nothing by itself (a firewall rule may allow StruKture there) | LIVE at the **stored** epoch (0 → 1) |
| nothing in 5 s | MAIN, otherwise (the BACKUP may be LIVE) | AMBIGUOUS: held, `boot-ambiguous {why}` (`public` — a path adapter, by the iface rule whether or not a path runs on it yet, is on Public, which may be why the BACKUP is not heard — `backup-term`, `handed-over`, `was-standby`, `peer-was-armed`, `corrupt`) |

AMBIGUOUS resolves only toward safety: the peer heard LIVE → STANDBY; heard STANDBY/BOOT → LIVE at `nextEpoch`. Otherwise only the operator's TAKE OVER. A backup.json no copy of which can be read: held, AMBIGUOUS, never armed, until ↻ NEW TOKEN or SET TOKEN writes a fresh one (the service then starts as at boot, once the fresh file is written).

**Switching BACKUP on with the gate open** (`backupConfigure({enabled:true})`): the first switch-on of a computer whose designation was never set listens 3 s for a MAIN's beacon with its outputs as they are (UDP only, role `listen`: the page keeps the role it has), then sets itself to BACKUP when it heard one (`designation-auto`), else MAIN (X19). Then: a computer that sent show output in the last 2 s — OSC, DMX, timecode it really sent (running, or HOLD's stopped frame; never an output only configured), or the page's own music, MIDI or LTC (the patch's `pageSending`) — goes LIVE at once with nothing held, and **claims no term**: its hello, welcome, `role` lines and heartbeats carry `so` (its stored epoch fences nobody, however new). The peer's first authenticated word settles it — an unheard claimant always loses: a LIVE peer runs the show and this computer stands down to STANDBY at once (cause `enable`, event `standby`), claiming nothing; a peer switched on LIVE too (`so`): the designated MAIN stays LIVE and the BACKUP stands down; a peer that is not LIVE: this computer runs the show and claims its term from then on (only now does backup.json's `liveEpoch` take that term, section 13). A designated BACKUP that was never paired never goes LIVE: it is held and stands by, unarmed, until it is paired. Otherwise the gate holds and the boot decision runs.

**Quitting** (`stop("quit")`): a LIVE computer with an armed peer holds every path first, then says `bye quit` (the STANDBY takes over at once) and writes `byeArmed`; a LIVE one with nobody armed holds nothing (Arena is restored as in 0.42.0, X15). BACKUP off on the LIVE computer says `bye backup-off`: the STANDBY stays STANDBY (`peer-backup-off`). BACKUP off on a STANDBY while the LIVE peer is heard is refused (`peer-live`).

## 12. Files

- The LIVE page offers files (`offer {show, files: [{songId, sha, kind, rel, path, size, title?}]}`); the files thread hashes each (SHA-256 streamed, paced, cancellable; cached by path + size + mtime in `<home>\Backup\sha-cache.json`) and sends one `manifest` of the whole offer once every file is hashed. Only offered files are served: `fileGet` for anything else (or another hash) answers `fileErr {id, reason: "not-offered"}`.
- The STANDBY page answers with `fetch {files: [{songId, kind, rel, size, sha256, dst}]}`. The native side checks each destination first: outside the StruKture home the page reported (`versions.home`) → `dst`; there already with other bytes → `exists`; there with these bytes → done (`have`). Then `fileGet {id, songId, rel, sha256}`, one file at a time.
- The LIVE side streams `fileBegin {id, size, sha256}` (MAC'd), `fd {id, i, data}` (base64 of ≤ 48 KiB, **no** MAC, no `s`), `fileEnd {id, sha256}` (MAC'd), paced 8 MiB/s while its page plays and 32 MiB/s while stopped.
- The receiver writes `<dst>.part-<8 hex>`, hashing as it writes; at `fileEnd` it checks the size and that the bytes hash to the `sha256` of the authenticated `fileBegin`, then renames into place — **never over a file that is there** (`exists`). A mismatch deletes the part file (`sha-mismatch`). Progress: inbox `files {queued, done, failed, bytesLeft, rateBps}` and `status.files`.

## 13. backup.json

`%APPDATA%\StruKture\backup.json` and `%LOCALAPPDATA%\StruKture\backup.json` (`~/Library/StruKture/backup.json` on the Mac), written by one writer thread, every copy, read back. The peer writes: `running` at start and stop, `epoch` on every change, `lastRole` on every role change, `liveEpoch` while LIVE in a **settled** term whenever its epoch moves (the term it runs the show in: a takeover, a boot LIVE, RECLAIM / TAKE OVER, or a switch-on the peer's first word confirmed as the show — never a switch-on no peer has settled yet; BACKUP off, which writes `lastRole` off, leaves it; a stand-down in that same term clears it to 0), `paired` at pairing, `peerArmedAtLastBeat` on a flip, `lastShow` when the LIVE page's show changes, `byeArmed` at a clean quit, the token at ↻ NEW TOKEN / SET TOKEN (which forget `paired`). The page never writes it. Fields and their meaning: the spec's section 1.3 (and `BackupConfig.h`).

## 14. The page seam

The page reaches the peer through one event, `strukture_backup_out` (no completion: it goes while the WebView is hidden); the host stamps `rxMono` on each message (and `hid` on a push). The peer answers through the inbox (`window.__STRUKTURE_BACKUP_IN__`, evaluated even while hidden) and the `backupStatus` poll; the host composes `role` and `holds` itself (from the peer's role changes and the gate) and adds the holds to every `beat` (X1). Every holds state — the `holds` message, every `beat`, the status — carries `holdsSeq`, the gate's generation read before its holds: the page applies a holds state only when its `holdsSeq` is newer than the one it applied (a poll that straddled a hold never reopens it). `backupConfigure({enabled:true, pageSending})`: the page's word that its own show output sounds.

| Page → native `kind` | Native does |
|---|---|
| `versions {sch, anv, ev, lf, home}` | its versions for the pair (a new page: its show reads `""` until it pushes one, X2) |
| `push {pageMonoSec, hz, bz, bzs, pl, str, midiHeld, tp, lv, show}` | the heartbeat's `pg`, `tp`, `show`, `rev`; the self-health of a STANDBY |
| `live {lv, state}` | LIVE: the `live` slot |
| `publish {show, rev, full, parts, chunk?, table}` | LIVE: kept per key; the part stream and the `table` |
| `offer` / `fetch` | section 12 |
| `ready` | STANDBY: IN SYNC; the `ready` slot to the LIVE computer |
| `request {request}` / `applied {parts}` | STANDBY: to the LIVE computer (an applied part's served file is deleted) |
| `step` | informational |

| Native → page `kind` (from the peer) | Fields |
|---|---|
| `beat` | `{role, epoch, watch, monoSec, artnetTc}` every 100 ms (the host adds `holds`, `holdsSeq`, `standbyAudio`); a LIVE computer's `epoch` is the one it went LIVE at (section 8) |
| `watch` | `{watch, quietMs, limitMs, cause, veto, armed}` on a change, ≤ 10 Hz while it counts |
| `tp` | the LIVE peer's transport, `atMono` on **this** computer's clock (STANDBY) |
| `live` / `table` / `parts` / `manifest` / `files` / `request` | the copy (`parts` and `manifest` as files the host serves) |
| `handover` | `{phase: "scheduled" \| "aborted" \| "done", side, atMono, epoch, fireFloor?}` |
| `peer` | `{heard, designation, host, versions, compat, role, epoch}` on a change |
| `event` | `{code, level, ...fields}` — section 15 |

## 15. Events (the LOG)

Native composes no user text: each event is a `code`, a `level` (`info` \| `warn`, never `error`) and fields; the page's `backupLog.ts` writes its one line. Never one a packet.

| Code | Fields |
|---|---|
| `enabled` / `disabled` | `{designation, live}` / — |
| `designation-auto` | `{designation}` |
| `listen-failed` | `{reason, listenCode}` — once each time the listen state changes, never at every 5 s retry |
| `public-network` | `{adapter}` (once per adapter, only for a Public path adapter through which no heartbeat has come since it went Public, once each of its paths has had 10 s: never at a pairing, never for one StruKture is allowed on) |
| `found` | `{host, designation}` |
| `paired` | `{host, designation, role, version, build, paths}` |
| `refused-token` / `refused-busy` / `refused-designation` / `refused-network` / `lockout` | `{host?, why?, address?, seconds?, designation?}` (once per address and reason in 10 min) |
| `compat-refused` / `compat-warn` | `{why, host, version, build, sch, mine, mineBuild, mineSch}` |
| `boot-live` / `boot-ambiguous` / `boot-unclean` / `standby` | `{why, epoch}` / `{why}` / — / `{host}` (`standby` also when a switch-on meets the LIVE computer and stands down) |
| `in-sync` / `armed` / `disarmed` | `{host, rev, armInMs}` / `{host, quietMs}` / `{why}` |
| `peer-quiet` / `peer-back` / `not-taking-over` | `{host, cause, quietMs, limitMs, armed, veto}` / `{host, afterMs}` / `{why: veto \| "unarmed", cause, host}` |
| `took-over` / `took-over-not-ready` / `taken-over` / `forced` | `{cause, from, fromHost, quietMs, epoch, atWallMs, designation}` / `{songId}` / `{cause, byHost, epoch, atWallMs}` / `{problem, host, epoch}` |
| `handover-done` / `handover-failed` / `handover-fallback` | `{side, reclaim, host, epoch, atWallMs}` / `{why: "no-ack" \| "refused", reason?, reclaim, host}` / `{host, epoch}` |
| `two-live` / `stale-live` / `peer-backup-off` / `show-changed` | `{epoch, host}` / `{host, epoch, known}` / `{host}` / `{host, show}` |
| `dmx-tail` | `{seconds}` (the host's zero frame says `dmx-zero {universes}`) |
| `rejected` | `{n, why}` (≤ 1 a minute) |

## 16. The fake and the tests

`backup_fake.py` (standard library only; `--help` lists everything) is a pretend StruKture: `--as main|backup`, `--token` (or `STRUKTURE_BACKUP_TOKEN`), `--peer host:tcp/udp`, `--listen host:tcp`, `--udp-port`, `--paths`, `--epoch`, `--discover`; as LIVE a scripted transport (`--play song:pos`, `--rate`, `--show`, `--rev`), `--push-project FILE.struk` (a part a song and a part a key, `--edit-every S`), `--offer-dir DIR` (files by sha256); fault cues `--die-after`, `--freeze-page-after`, `--busy-from/--busy-for/--busy-kind`, `--show-lost-after`, `--show-net-down-after`, `--bye-after [--bye-reason]`, `--stall-tcp-after`, `--drop-path IP --after S`, `--claim-live-epoch`, `--forge`, `--replay`, `--version`/`--schema`, `--reclaim-at`/`--take-over-at`, `--late-abort S` (call the hand-over off S s after asking), `--refuse-handover REASON`; `--json` (one object a line, then a summary), `--check` (exit 1 when it never paired or a hand-over it asked for did not happen). Its pure functions are a second implementation of sections 4–11.

| Test | What |
|---|---|
| `cpp/juce_app/tests/test_backup_wire.cpp` | the vectors of 4.4, the MAC tail, the window, the beacon and heartbeat codecs, the version table, UTF-8 cutting, the streamed SHA-256 and base64 |
| `cpp/juce_app/tests/test_backup_liveness.cpp` | the watch table and its guards, the vetoes, every boot row, arming, the hand-over fallback |
| `cpp/juce_app/tests/test_backup_peer.cpp` | two peers in one process over loopback on a stepped clock (two paths, 127.0.0.1 and 127.0.0.2): pairing and every refusal, 20 Hz on two paths, the takeovers, `bye`, the boot rows across restarts, F17, F26, the hand-over with a 37 ms clock offset and its failures, the file sync, a manifest over 64 KiB right after the welcome, a mid-show switch-on and X19, a switch-on beside the computer that runs the show, X2's show-lost, the four-path rig (two networks in one subnet: unused cross pairs, both adapters show adapters, a pulled show cable taking nothing over), a Wi-Fi in the show network's subnet, a direct cable in a subnet of its own (DJ Link on the show NIC: the `link` takeover), a switch-on settled or stood down and the lone start after it, a Public cable the firewall blocks, BACKUP off and on again; the golden session against a real MAIN; and, with a Python on the PATH (`STRUKTURE_TEST_PYTHON` first), the fake as the MAIN: pair, die, takeover, then RECLAIM |
| `scripts/tests/test_backup_fake.py` | the same vectors and tables against the fake's reference, the golden session recomputed, two fakes over loopback (a takeover on quiet, a hand-over) |

`scripts/tests/backup_session.jsonl`: a head (`token`, the peer ids, the nonces, `proof`, `serverProof`, `sessionKey`) and the lines of one pairing — `c2s` / `s2c`, `channel` `hello` \| `challenge` \| `proof` \| `welcome` \| `tcp-mac` \| `udp`, the exact `text`, and `expect` for what the MAIN must answer.

### Notes on 0.43.0

- The link-return hold (guard 6: hold G1/G2 on a LIVE computer whose path adapters all came back until it hears the peer) is not built: the gate has no hold of the network paths alone, and a full hold would drop the DJ Link join and hand Arena over. A MAIN whose cable comes back after a takeover sends until the first heartbeat of the newer term reaches it (≤ 50 ms), then is fenced with one zero frame.
- With the network cut, two STANDBYs pressing TAKE OVER ANYWAY both go LIVE until they meet; the newer term (the MAIN's) stays. SHOW CHECK `backup-two-live` says it on both meanwhile.
- Two path adapters in one subnet (a link-local show network and a link-local direct cable) are two paths; the cross pairs are unused. Show adapters go by subnet alone (section 9.3), so both are show adapters: a pulled show cable keeps `sn: 1`, its heartbeats go on over the cable and nothing takes over by itself — the safe way, never a false takeover; TAKE OVER by hand. Give the direct cable fixed addresses in a small private subnet of its own for the `link` cause.
