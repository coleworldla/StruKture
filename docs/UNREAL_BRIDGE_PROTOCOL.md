# UNREAL BRIDGE protocol 1 (StruKture 0.41.0)

For the StruKture Link plugin on the Unreal computer: everything the plugin needs is in this file and in eval3_conformance.json.

Both ship in StruKture's `Helpers\unreal` folder beside `unreal_bridge_fake.py`, a pretend Unreal that checks the network, the token and this protocol from the Unreal computer before the plugin does (section 19). StruKture's side of the bridge ships in 0.41.0 for Windows; the Mac version of StruKture's bridge is on hold. The plugin targets Unreal Engine 5.8: every Unreal API this file names is a suggestion to verify against UE 5.8 on the Unreal computer.

Sections 3 to 15 are normative: StruKture (`UnrealBridgeServer`), the fake client and StruKture's tests implement exactly them. In the message examples the tokens, ids, versions and hashes are illustrative; the worked example of section 5, the lane's numbers in section 10.1 and Appendix A are exact (StruKture's own code computed them).

| | |
|---|---|
| 1 | [At a glance](#1-at-a-glance) |
| 2 | [What to change in the plugin coming from the MCP gateway](#2-what-to-change-in-the-plugin-coming-from-the-mcp-gateway) |
| 3–15 | [Ports and discovery](#3-ports-and-discovery) · [Framing](#4-framing-and-general-rules) · [Pairing](#5-pairing-the-token-and-the-challenge) · [Roles](#6-roles) · [welcome, role, bye, error](#7-welcome-role-bye-error) · [Clock sync](#8-clock-sync) · [Transport](#9-transport-strukture--every-paired-client) · [Lanes and moods](#10-lanes-and-moods) · [Hello and bindings](#11-the-heartbeat-hello-and-bindings-unreal--strukture) · [Requests](#12-requests-strukture--the-primary-and-their-answers) · [Audio](#13-audio-primary-only) · [Beacon](#14-the-beacon-udp-47939) · [When the link drops](#15-when-the-link-drops-client-rules) |
| 16–20 | [Errors and closing](#16-errors-and-closing) · [Networks and firewalls](#17-networks-firewalls-windows-and-macos) · [Security](#18-security) · [The fake client](#19-the-fake-client) · [StruKture's LOG](#20-what-struktures-log-shows) |
| A–C | [The golden session](#appendix-a--the-golden-session-pair-and-bake) · [Changes](#appendix-b--changes) · [StruKture's own side](#appendix-c--struktures-own-side) |

## 1. At a glance

```
 StruKture computer                                                Unreal computer
 +------------------------------------------+                      +------------------------------------------+
 | StruKture (Windows)                      |                      | Unreal Editor 5.8 + StruKture Link       |
 |                                          |                      |                                          |
 | beacon, 1 s (10 s with a primary)        | --- UDP 47939 -----> | beacon receiver: every StruKture         |
 |   (never the token)                      |                      |   heard, by computer and tokenId         |
 |                                          |                      |                                          |
 | UNREAL BRIDGE, TCP 47930                 |<-- connect, pair --- | TCP client on an FRunnable               |
 |   listens on the chosen adapter          |                      |   hello > challenge > proof > welcome    |
 |   transport 20 Hz, lanes, moods,         |--- newline JSON ---> |   time pings, heartbeat hello 1/s,       |
 |   requests, audio                        |<-- both directions --|   bindings, inspect, bake reports        |
 |                                          |                      |                                          |
 | MCP gateway 127.0.0.1:47410              |                      | (same computer only: the gateway         |
 |   loopback only, unchanged               |                      |   is not reachable from the network)     |
 +------------------------------------------+                      +------------------------------------------+
        StruKture never connects out: the Unreal computer connects to StruKture.
```

- **Protocol 1**, first shipped in StruKture 0.41.0. TCP, newline-delimited JSON, both directions on one socket, plus a UDP beacon.
- **StruKture listens, Unreal connects.** StruKture never connects out.
- StruKture → Unreal: the playhead (`transport`, 20 Hz and on every change), the lanes (`lanes*`), the moods (`moods`), requests
  (`inspectRequest`, `bakeRequest`, `bakeCancel`, `openAsset`), the song's audio on request.
- Unreal → StruKture: `hello` (pairing, then the heartbeat with what it applies), `time`, `bindings`, `inspect`, `bakeProgress`,
  `bakeReport`, `ack`, `lanesRequest`, `audioRequest`, `audioCancel`, `bye`.
- In protocol 1 Unreal never moves StruKture's playhead or edits its lanes: it reports. CREATE LANES is the operator's action.
- With the bridge off the plugin keeps working on the MCP gateway on the same computer, as before.

## 2. What to change in the plugin coming from the MCP gateway

Until now StruKture Link read StruKture through the MCP gateway (`127.0.0.1:47410`): it polled `get_transport` for the playhead and `get_keyframes` for the lanes. That works only on the same computer, every poll costs a round trip through StruKture's interface, the playhead arrives late and unevenly, and `get_keyframes` still rounds a bend to 3 decimals. The bridge replaces the polling:

1. **Stop polling** `get_transport` and `get_keyframes` while the bridge is connected. Keep the MCP path as the fallback for StruKture with the bridge off on the same computer (section 3, discovery); when the plugin reads over MCP, send `"client": "StruKture Link (Unreal)"` once per connection so StruKture's LOG names it, and `"quiet": true` among a read's arguments so StruKture never moves the operator's view for it. On that fallback:
   - `get_lanes_feed` over MCP answers the raw body by default — the bridge's keys body with the moods in it (`kind` `raw`, version `r…`; its `keysVersion` is the keys body's version) — and the baked body with `baked: true` (`kind` `baked`, version `v…`). It never answers the keys body itself (`kind` `keys`, version `k…`, `moods` null): that one is the bridge's only. The raw body is safe to poll twice a second: pass its version back as `v`, and an unchanged feed answers `{"unchanged": true}`; the baked body is a heavy build after any moods change, so ask for it when you bake, never in a poll. An answer over 4,000,000 characters is refused with `the feed of “<song>” is <x.y> MB — too big for one MCP answer: ask for some lanes (lanes: [ids]); the UNREAL BRIDGE carries it whole` (for the baked body: `… ask for some lanes (lanes: [ids]) or leave the mood-baked keys out (no baked: true); …`).
   - `get_lanes_feed` with no `song` answers the song `get_transport` names — the engine's song, or the incoming one while `get_transport` says `loading` — never the set list's highlighted song, which runs ahead of the engine while a song decodes and stays ahead of it when that song's audio is missing. Pair the two by song all the same (two calls can straddle a switch): play a body only while its `song.id` equals the newest `get_transport.song` and `loading` is false; otherwise hold the last pose — the song rule section 10 gives the bridge.
   - `get_transport` carries `loading` (boolean): true while a song is being switched in — `song`/`songName` name the incoming song and `positionSec`/`durationSec` are its own, but its analysis and lanes are not in the engine yet and the lanes that play are still the previous song's. Hold while `loading` is true. When the switch ends without the engine taking that song (its analysis fails or throws), `loading` goes false at once and `song`/`songName` name the engine's song again — the lanes StruKture plays — while `positionSec`/`durationSec` are the clock's, which already holds the new song's audio: exactly what StruKture itself sends then.
   - An error with `"id": null` answers no request by id: the gateway refused the line before it reached StruKture, so nothing ran — `-32003` (a 33rd connection; the gateway closes), `-32600` (a line over 1 MB; the gateway closes) or `-32700` (not one strict JSON object in valid UTF-8 — section 4's rules — or nested deeper than 64; checked before the token). With one request in flight it is that request's answer: never wait on for an id after it. Before it closes, the gateway half-closes and reads what the client still sends (a refused 33rd connection for up to 10 s), so the error line can be read. Every refusal is in StruKture's LOG — the first of a kind at once, the same kind again within a minute as a count when that minute ends — and so is a request with no answer in 300 s.
2. **Find StruKture** (section 3): on StruKture's own computer by its discovery files — the port and the token in `unreal-bridge.json` (or `bridgePort` in `mcp.json`), then connect to `127.0.0.1` — not by the beacon; from another computer by its beacon (section 14) or by a typed address and port.
3. **Pair once** with the bridge token (section 5): keep the token in the plugin's per-user settings, prove it with HMAC-SHA256 (Unreal has no built-in HMAC-SHA256: section 5.1 has the code), and check `serverProof` before you apply anything.
4. **Sync the clock** (section 8) and **follow `transport`** (section 9): hold at `positionSec` until `monoSec`, then extrapolate with the rate; follow the newest transport exactly (slew, if at all, only a difference under 20 ms — never decide by `reason`); hold on `stale` and before the first clock sample.
5. **Play the lanes**: live, the keys body whose version equals `transport.lanesVersion` and whose song is `transport.song.id`, reshaped by the newest `moods` message — any other moment, hold the last pose; for a bake, the baked body the `bakeRequest` names (section 10). Evaluate them with the grammar of section 10.2 and run `eval3_conformance.json` in an automation test.
6. **Say what you do**: a heartbeat `hello` every second with what you apply and your clock fit, and `bindings` when they change (section 11).
7. **Answer requests**: `inspectRequest` (RE-READ), `bakeRequest`, `bakeCancel` (its `ack` ok ends the bake, even after the 5 s deadline: send it once the bake has stopped), `openAsset` (section 12) — heavy work time-sliced, hellos going on.
8. **Fetch audio by its SHA-256** (section 13), only when a bake asks for it, and cache it as `<sha256>.<ext>`.
9. **Follow the link-drop rules** (section 15): hold the last pose, reconnect with backoff, restore actors only when the operator switches TEST LIVE off.

## 3. Ports and discovery

| What | Value |
|---|---|
| Bridge | **TCP 47930** by default, configurable 1024–65535 in Settings › UNREAL BRIDGE, no port walk. Refused: the ports StruKture's other services and the show programs beside it use (among them the MCP server 47410–47419, the NETWORK VIEWER 47420–47429, the NOTCH BRIDGE 47910, Unreal Editor's own MCP server 8000, Remote Control 30010 and 30020, nDisplay 41000–41003, Art-Net 6454 — Settings › UNREAL BRIDGE says which), and always 47939. |
| Beacon | **UDP 47939**, fixed, sent by StruKture. |
| MCP gateway | 127.0.0.1:47410 (unchanged, loopback only). |

How a plugin finds StruKture:
1. **On StruKture's own computer: the discovery files below, not the beacon.** `unreal-bridge.json` with `"running":true` gives
   the port and the token (`bridgePort` in `mcp.json` the port): connect to `127.0.0.1:<port>` — the bridge always listens on
   127.0.0.1, whatever network it is set to. The beacon is no way there: its copy to `127.0.0.1:47939` is one unicast datagram,
   and Windows hands a unicast datagram to only one of the sockets bound to that port, so with two programs listening on that
   computer (StruKture Link and the fake client) one of them hears no beacon (section 14).
2. **From another computer: the beacon** (section 14): it lists every StruKture on the show network by computer name, project
   and `tokenId`.
3. **Typed host:port** — always works, also across routers and VLANs that stop broadcasts.

The discovery files (on StruKture's computer, both of the same trust):
- **`mcp.json`** (MCP on): `{"port", "token", "app":"StruKture", "version", "build"}` plus `"bridgePort"` only while the bridge
  listens. Windows `%APPDATA%\StruKture\mcp.json` (and `%LOCALAPPDATA%`), Mac `~/Library/StruKture/mcp.json`. It never carries
  the bridge token.
- **`unreal-bridge.json`**: the bridge's own file, next to `mcp.json`:
  `{"v":1,"app":"StruKture","token":"7K3Q-9XWM-2PDA-H4TN-ZB8R","tokenId":"…","created":"2026-10-20T14:03:11.000Z","running":true,"live":false,"port":47930,"interface":"192.168.1.5","addresses":["192.168.1.5"],"version":"0.41.0","build":"155"}`.
  A same-machine plugin may read the token from it and pair without typing. `running` is true while the bridge listens, with
  its `port` (0 when it does not); after StruKture stopped unexpectedly the file can still say `running:true` — the connect to
  127.0.0.1 then fails, and the plugin says so. `created` (when the token was made) is UTC, `YYYY-MM-DDTHH:MM:SS.mmmZ`; a file
  written with a local offset is rewritten in UTC on the next save.

## 4. Framing and general rules

- One JSON **object** per line, UTF-8, ending in `\n`; a trailing `\r` is stripped; empty lines are ignored; no BOM; no raw
  newline inside a line. Decode each complete line from its bytes (never per read chunk: a `›` may straddle two reads).
- Every message has `"v":1` and `"type"`. Unknown fields and unknown types are ignored by both sides.
- **Limits, client → StruKture:** before pairing (hello #1 and hello #2) a line is at most **64 KiB**; after pairing at most
  **4 MiB** (`welcome.maxLineBytes`). Over the size → `error too-big` and close.
- **Strict JSON in valid UTF-8**, every line StruKture reads: a line is parsed only when it is **one JSON object** (RFC 8259)
  **in valid UTF-8**, nested at most **32** deep. Refused: an overlong UTF-8 form, a surrogate, anything over U+10FFFF, a stray
  continuation byte, a raw control character or NUL inside a string; single quotes; an escape other than `\"` `\\` `\/` `\b`
  `\f` `\n` `\r` `\t` `\uXXXX`; a number outside the RFC's grammar (`01`, `1.`, `.5`, `+1`, `NaN`, `Infinity`); a trailing
  comma; anything but space, tab, CR or LF after the object. Any such line → `error bad-json`: fatal before pairing; after
  pairing each one is counted and the 5th in a row is fatal. StruKture checks this before it parses, a byte at a time: its
  parser takes more than JSON (a `'…'` string, an overlong `C1 9B` read as `[`) and would see nesting the depth count cannot.
  So write every line with a JSON writer, and a non-finite number as null.
- **Limits, StruKture → client:** every line is at most **1 MiB** — the size a client must accept. A `moods` message may come
  close to it; every other line stays under 512 KiB, and big bodies come in parts (section 10).
- **Times** are seconds as JSON numbers. `monoSec`/`rxMono`/`txMono`: StruKture's steady clock (arbitrary origin, never jumps).
  `wallSec`/`rxWall`/`txWall`: StruKture's Unix epoch — information only, never needed by the client algorithm. Positions are
  song-local seconds; a TC offset never enters them (it rides in the song block).
- **Order** is kept per kind (control lines in order, audio chunks in order, lane parts in order). `transport` is latest-wins,
  so `seq` may have gaps. Replies are matched by `id`, never by position.
- A **new `session`** in `welcome` means StruKture restarted (or the bridge did): reset everything you hold from it.
- **Never half-close** (`Shutdown(Write)`): close the socket when done.
- **Numbers** StruKture writes in `transport` are fixed notation (never `e+`): `monoSec`, `wallSec`, `durationSec` with 6
  decimals; `positionSec`, `loop.a`, `loop.b` with 9; `rate` with 9, trailing zeros trimmed; a non-finite value is written 0.

**In Unreal** (verify each against UE 5.8):

- Build the TCP client with `FTcpSocketBuilder(TEXT("StruKture Link")).AsBlocking()` (or non-blocking with your own waits) and call `FSocket::SetNoDelay(true)` right after connecting — check its result and log when it fails: without it the transport and the time replies wait for Nagle.
- Connect, read and send on an `FRunnable` (one thread for the socket), never on the game thread; hand the newest transport, the bodies and the requests to the game thread through a lock or a queue.
- Split the stream into lines on the `\n` byte, then decode each complete line from UTF-8 (`FUTF8ToTCHAR` over the line's bytes). Never decode per `Recv` chunk: a `›` or any other multi-byte character can straddle two reads.
- Size the line buffer for 1 MiB (StruKture's longest line). Check the line's size and its nesting depth before `FJsonSerializer` sees it (a counter over `{`/`[` outside strings is enough); drop what is too deep.
- Write each line with `TJsonWriter` (condensed) and send its UTF-8 (`FTCHARToUTF8`). Check in UE 5.8 what it writes for a NaN or infinite double — StruKture refuses `nan`, `inf` and `NaN` — and write null for one yourself; an FString holding a lone UTF-16 surrogate (a broken paste) does not make valid UTF-8, so strip such text from host, level and actor names first.
- Never `Shutdown(ESocketShutdownMode::Write)`: send your `bye`, then close the socket.

## 5. Pairing: the token and the challenge

**The token** belongs to this computer's user account; it is kept across launches until the operator makes or sets another.
- 20 characters from the Crockford alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (100 bits from the OS random source), shown in
  5 groups: `7K3Q-9XWM-2PDA-H4TN-ZB8R`.
- **Normalised form**: upper-cased, `-`, space and `_` removed, `O`→`0`, `I`→`1`, `L`→`1`; it must then be exactly 20 characters
  of the alphabet. **K** = the ASCII bytes of the normalised form (20 bytes) — the HMAC key.
- `tokenId` = the first 8 lowercase hex characters of `HMAC-SHA256(K, "strukture-bridge-1|id")`. It identifies a token without
  revealing it; the beacon and the hello carry it.
- The token itself **never travels**: not in hellos, the beacon, mcp.json, the LOG or any MCP answer.

**The handshake** (StruKture sends nothing before it but `auth-challenge` and at most one fatal auth error):

1. Client → `hello` #1: `{"v":1,"type":"hello","clientId":"5d0c6f9e-1b2a-4c55-9e1f-0a8b7c6d5e4f","tokenId":"260fd394","clientNonce":"0a1b2c3d4e5f6071", …any hello field (section 11)}`.
   `clientNonce`: 16 lowercase hex characters from the client's random source, new per connection. `clientId`: stable per Unreal
   install (a GUID it keeps); missing → StruKture uses `"ip:<address>"`. Hello #1 and #2 may carry the heartbeat's fields (a
   reconnecting plugin builds them from its state): a pairing line may be up to 64 KiB — keep `missing` to at most 200 ids,
   which is all StruKture keeps.
2. StruKture:
   - `tokenId` is not this machine's → `{"v":1,"type":"error","code":"auth","message":"wrong token — copy it from StruKture › Settings › UNREAL BRIDGE","id":null,"fatal":true,"retry":false}` and closes;
   - the first line is not a hello → the same error with message `send hello with the bridge token first`;
   - else → `{"v":1,"type":"error","code":"auth-challenge","nonce":"9f1c2a7e5b3d4c60","fatal":false}` (`nonce`: 16 lowercase hex, fresh
     per connection).
3. Client → `hello` #2: the same `clientId`, `tokenId`, `clientNonce`, plus
   `"proof": hex(HMAC-SHA256(K, "strukture-bridge-1|client|" + clientId + "|" + nonce + "|" + clientNonce))` (64 lowercase hex),
   **`t0` (required)** — its own clock now, the first clock sample — and every hello field it has.
4. StruKture: proof wrong → `error auth` (fatal, `retry:false`); `v` ≠ 1 → `error version` (fatal); 8 watchers already and this one
   would watch — or it would take the panel (`takeOver`, or a real client replacing a test client, section 6) from a primary
   that then has no room to watch → `error busy` (fatal); otherwise **`welcome`** with
   `"serverProof": hex(HMAC-SHA256(K, "strukture-bridge-1|server|" + clientNonce + "|" + nonce))`.
5. The client checks `serverProof`. A mismatch means this is not the StruKture that holds its token: close, apply nothing, bake
   nothing, and say so.

**Deadlines:** hello #1 within 2 s of connecting, hello #2 within 2 s of the challenge, 4 s in all → `error auth-timeout`.
Comparisons are constant-time. A `proof` in a hello before the challenge is ignored (the challenge is sent). Between the
`auth-challenge` and hello #2, every line that is not a `hello` carrying `proof` is ignored — a `time` ping, an early heartbeat
hello, an unknown type: it is not a wrong token and not a lockout strike, and only the deadlines above apply. A hello with
`proof` present (any value but null, even `""`) is hello #2 and is checked.

**Worked example** (also in the golden transcript, Appendix A): token `TEST-2345-6789-ABCD-EFGH` → K = `TEST23456789ABCDEFGH`;
`tokenId` = `260fd394`; with `clientId` `fake-test`, `nonce` `9f1c2a7e5b3d4c60`, `clientNonce` `0a1b2c3d4e5f6071`:
`proof` = `4675d55776b2ecf1b25443c511e71ef51a347834b42fac9325332d2e9266036a`,
`serverProof` = `f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5`.
HMAC-SHA256 self-test (RFC 4231 case 1): key = 20 × `0x0b`, data `Hi There` →
`b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7`.

**Refusing strangers:**
- **Lockout** per peer address: 5 *distinct* failed `tokenId`s, or failed proofs, within 60 s → `error auth-wait`
  `{"fatal":true,"retryAfterSec":60}` for 60 s, even with the right token. A stale token retried over and over counts once. The
  operator copying, showing, making or setting the token in Settings lifts every lockout.
- **Fatal auth** carries `retry:false`: the client stops reconnecting until its token is edited.
- **Pending** (unpaired) connections: at most 2 per address and 16 in all. A connection beyond that closes the oldest pending
  one, taking first from addresses that have not paired this session.
- **Network rule:** a peer must be on the subnet of the interface it arrived on (loopback always qualifies), unless the operator
  ticked "Allow routed computers" → else `error auth-network` (fatal) `StruKture accepts Unreal only from its show network (192.168.1.0/24) — or tick Allow routed computers in Settings › UNREAL BRIDGE`.
  Switching Allow routed computers off closes every connection, paired or still pairing, that the rule now refuses: each gets
  that same `error auth-network` (fatal), then the close.

After `welcome` the client sends `hello` every 1 s as its heartbeat (section 11), without `tokenId`/`clientNonce`/`proof` (ignored
if present). `connected` = a hello in the last 3 s. 20 s with nothing heard → `bye silent` and close.

### 5.1 HMAC-SHA256 in the plugin (reference code)

Unreal has no built-in HMAC-SHA256 (`FSHA1::HMACBuffer` is SHA-1). Build HMAC (RFC 2104) over a SHA-256 you have: the engine's OpenSSL module, or the PlatformCrypto plugin's SHA-256 (`FEncryptionContextOpenSSL::CalcSHA256` / `FSHA256HasherOpenSSL` — check the names and signatures in UE 5.8). The header below is plain C++17 with no engine types; it takes any SHA-256 as a function. It was compiled with MSVC and checked against every vector of 5.2, with Windows' own SHA-256 (BCrypt) as the hash.

```cpp
// StruKtureBridgeAuth.h - the UNREAL BRIDGE's pairing maths (bridge protocol 1): the token's normal form, tokenId,
// the client's proof and the server's proof, all HMAC-SHA256 (RFC 2104) over any SHA-256 you hand it.
// Plain C++17, no engine types: test it first against the vectors in docs/UNREAL_BRIDGE_PROTOCOL.md.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace StruKtureBridge {

// Any SHA-256: hash Len bytes at Data into the 32 bytes at Out.
using FSha256Fn = void (*)(const uint8_t* Data, size_t Len, uint8_t Out[32]);

// HMAC-SHA256 (RFC 2104): H((K0 ^ opad) || H((K0 ^ ipad) || message)), SHA-256's block is 64 bytes.
inline void HmacSha256(FSha256Fn Sha256, const uint8_t* Key, size_t KeyLen, const uint8_t* Msg, size_t MsgLen, uint8_t Out[32])
{
    constexpr size_t Block = 64;
    uint8_t K0[Block] = {};
    if (KeyLen > Block)
        Sha256(Key, KeyLen, K0);                       // a key longer than a block is hashed first
    else if (KeyLen > 0)
        std::memcpy(K0, Key, KeyLen);                  // a shorter one is padded with zeros
    std::vector<uint8_t> Inner(Block + MsgLen);
    std::vector<uint8_t> Outer(Block + 32);
    for (size_t i = 0; i < Block; ++i)
    {
        Inner[i] = static_cast<uint8_t>(K0[i] ^ 0x36);
        Outer[i] = static_cast<uint8_t>(K0[i] ^ 0x5c);
    }
    if (MsgLen > 0)
        std::memcpy(Inner.data() + Block, Msg, MsgLen);
    Sha256(Inner.data(), Inner.size(), Outer.data() + Block);
    Sha256(Outer.data(), Outer.size(), Out);
}

inline std::string ToLowerHex(const uint8_t* Bytes, size_t Len)
{
    static const char* Digits = "0123456789abcdef";
    std::string Hex;
    Hex.reserve(Len * 2);
    for (size_t i = 0; i < Len; ++i)
    {
        Hex.push_back(Digits[Bytes[i] >> 4]);
        Hex.push_back(Digits[Bytes[i] & 15]);
    }
    return Hex;
}

// HMAC-SHA256 of a UTF-8 message keyed with the normalised token's 20 ASCII bytes, as 64 lowercase hex.
inline std::string HmacHex(FSha256Fn Sha256, const std::string& Key, const std::string& MessageUtf8)
{
    uint8_t Mac[32];
    HmacSha256(Sha256, reinterpret_cast<const uint8_t*>(Key.data()), Key.size(),
               reinterpret_cast<const uint8_t*>(MessageUtf8.data()), MessageUtf8.size(), Mac);
    return ToLowerHex(Mac, sizeof(Mac));
}

// The token as typed -> its normal form K: upper case, '-', ' ' and '_' removed, O -> 0, I and L -> 1; then exactly
// 20 characters of 0123456789ABCDEFGHJKMNPQRSTVWXYZ. "" when it is not a bridge token.
inline std::string NormalizeToken(const std::string& Typed)
{
    static const char* Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    std::string K;
    for (char c : Typed)
    {
        if (c == '-' || c == ' ' || c == '_')
            continue;
        if (c >= 'a' && c <= 'z')
            c = static_cast<char>(c - 'a' + 'A');
        if (c == 'O')
            c = '0';
        else if (c == 'I' || c == 'L')
            c = '1';
        if (std::strchr(Alphabet, c) == nullptr || c == '\0')
            return {};
        K.push_back(c);
    }
    return K.size() == 20 ? K : std::string();
}

// tokenId: names the token without revealing it (the hello and the beacon carry it).
inline std::string TokenId(FSha256Fn Sha256, const std::string& K)
{
    return HmacHex(Sha256, K, "strukture-bridge-1|id").substr(0, 8);
}

// hello #2's proof. ClientIdUtf8 exactly as sent in hello #1 (printable, at most 200 characters: StruKture signs what it
// keeps); Nonce = the auth-challenge's nonce; ClientNonce = your 16 lowercase hex from hello #1.
inline std::string ClientProof(FSha256Fn Sha256, const std::string& K, const std::string& ClientIdUtf8, const std::string& Nonce, const std::string& ClientNonce)
{
    return HmacHex(Sha256, K, "strukture-bridge-1|client|" + ClientIdUtf8 + "|" + Nonce + "|" + ClientNonce);
}

// What welcome.serverProof must equal: the StruKture that answered holds your token.
inline std::string ServerProof(FSha256Fn Sha256, const std::string& K, const std::string& ClientNonce, const std::string& Nonce)
{
    return HmacHex(Sha256, K, "strukture-bridge-1|server|" + ClientNonce + "|" + Nonce);
}

// Compare proofs in constant time.
inline bool ConstantTimeEquals(const std::string& A, const std::string& B)
{
    if (A.size() != B.size())
        return false;
    unsigned char Diff = 0;
    for (size_t i = 0; i < A.size(); ++i)
        Diff |= static_cast<unsigned char>(A[i] ^ B[i]);
    return Diff == 0;
}

} // namespace StruKtureBridge
```

With the engine's OpenSSL module (`PrivateDependencyModuleNames.Add("OpenSSL")` or `AddEngineThirdPartyPrivateStaticDependencies(Target, "OpenSSL")` in the plugin's `Build.cs` — verify in UE 5.8):

```cpp
THIRD_PARTY_INCLUDES_START
#include <openssl/sha.h>
THIRD_PARTY_INCLUDES_END
#include "StruKtureBridgeAuth.h"

static void Sha256OpenSsl(const uint8_t* Data, size_t Len, uint8_t Out[32]) { SHA256(Data, Len, Out); }

// FString to the UTF-8 bytes the proof signs
static std::string Utf8(const FString& S) { FTCHARToUTF8 U(*S); return std::string(U.Get(), U.Length()); }

const std::string K = StruKtureBridge::NormalizeToken(Utf8(TokenTyped));      // "" = not a bridge token: say so, do not connect
const std::string Proof = StruKtureBridge::ClientProof(Sha256OpenSsl, K, Utf8(ClientId), Utf8(Nonce), Utf8(ClientNonce));
const bool bIsOurStruKture = StruKtureBridge::ConstantTimeEquals(
    StruKtureBridge::ServerProof(Sha256OpenSsl, K, Utf8(ClientNonce), Utf8(Nonce)), Utf8(Welcome.ServerProof));
```

### 5.2 Test vectors

Run these in an automation test before the plugin ever connects:

| What | Input | Expected |
|---|---|---|
| HMAC-SHA256, RFC 4231 case 1 | key = 20 × `0x0b`, data `Hi There` | `b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7` |
| HMAC-SHA256, RFC 4231 case 2 | key `Jefe`, data `what do ya want for nothing?` | `5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843` |
| HMAC-SHA256, RFC 4231 case 6 (key over a block) | key = 131 × `0xaa`, data `Test Using Larger Than Block-Size Key - Hash Key First` | `60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54` |
| K | token `TEST-2345-6789-ABCD-EFGH` (or `test 2345-6789_abcd-efgh`) | `TEST23456789ABCDEFGH` |
| not a token | `O0I1L` (normalises to `00111`, not 20 characters) | refused |
| tokenId | K above | `260fd394` |
| proof | K, clientId `fake-test`, nonce `9f1c2a7e5b3d4c60`, clientNonce `0a1b2c3d4e5f6071` | `4675d55776b2ecf1b25443c511e71ef51a347834b42fac9325332d2e9266036a` |
| serverProof | K, clientNonce `0a1b2c3d4e5f6071`, nonce `9f1c2a7e5b3d4c60` | `f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5` |
| a wrong proof (the golden `wrong-proof`: the two nonces swapped, refused with `auth`) | K, clientId `fake-test`, nonce `0a1b2c3d4e5f6071`, clientNonce `9f1c2a7e5b3d4c60` | `fb9d7cb447588e4eed0af0b4cebfc3459ca24265bdb990e3e475670814293e6c` |
| proof of a non-ASCII clientId (its UTF-8 bytes) | K, clientId `STAGE-PC › 1`, the same nonces | `d645efd64bd761473e0e1b2f139628ca32e5f5631cf9c463c520340b35caa72b` |
| tokenId (the golden `wrong-token`: a second real token) | token `7K3Q-9XWM-2PDA-H4TN-ZB8R` | `fb9bee4c` |

### 5.3 Pairing notes for the plugin

- **clientId**: a GUID the install keeps (`FGuid::NewGuid()` once, saved in the plugin's per-user settings), printable characters only, at most 200. StruKture signs the clientId it keeps — control characters stripped, cut to 200 characters, trimmed — so anything else makes a right token fail. With no clientId StruKture uses `ip:<address>`, which the plugin cannot reliably know: always send one.
- **clientNonce**: 16 lowercase hex, new for every connection (for example the first 16 hex digits of a fresh `FGuid` in `EGuidFormats::Digits`, lower-cased). It must be fresh, not secret.
- **The token** is typed or pasted once (or read from `unreal-bridge.json` on the same computer) and kept with the plugin's per-user settings. Normalise it before you use it; show the operator only its last four characters.
- After a fatal `auth` with `retry:false`, stop reconnecting until the operator edits the token; after `auth-wait`, wait `retryAfterSec`.

## 6. Roles

- `hello.role`: `"primary"` (default — asks to drive the panel) or `"watcher"`. `hello.takeOver: true` takes the panel from the
  current primary. `hello.fake: true` marks a test client (`unreal_bridge_fake.py`). `role` and `fake` are read from the pairing
  hello (hello #2) only; `takeOver` from any hello (below).
- **The primary** drives the panel: it alone gets requests (inspect, bake, open asset), and only its bindings, inspect, bake
  reports, acks and audio requests are taken. **Watchers** (at most 8) get `transport`, `lanes` (keys bodies), `moods` and
  `time`; any primary-only message from a watcher gets `error read-only` once per type and is ignored.
- A client asking for primary becomes primary when there is none; when there is one, it becomes a watcher — unless `takeOver`
  (the old primary gets `role watcher`, reason `taken-over`) or the current primary is a fake and the newcomer is not (the fake is
  demoted the same way). When 8 watchers are paired already the primary it would demote has no room to watch: the newcomer gets
  `error busy` (fatal) instead.
- **TAKE OVER after pairing:** `takeOver` acts in any hello when it turns true — the connection's previous hello said false or
  left it out. A watcher whose heartbeat hello says `takeOver:true` becomes the primary: it gets
  `{"v":1,"type":"role","role":"primary","readOnly":false,"reason":"took-over"}` and the old primary `role watcher`, reason
  `taken-over`. Send `takeOver:true` in one hello per TAKE OVER press, then false again: a flag left on does nothing more (and a
  pairing hello that said true counts as the press).
- The same `clientId` reconnecting replaces its old connection at once (the old gets `bye replaced`).
- When the primary leaves, the oldest **non-fake** watcher that asked for primary is promoted (`role primary`, reason `promoted`).
  A fake is never promoted. No candidate → no primary until one asks.
- A fake client's bindings and bake reports are never counted for SHOW CHECK or stamped; the panel labels it TEST CLIENT.
- nDisplay: let the primary node connect and replicate to the cluster through nDisplay cluster events; up to 8 nodes may watch.

## 7. welcome, role, bye, error

```json
{"v":1,"type":"welcome","protocol":1,"app":"StruKture","version":"0.41.0","build":"155","host":"FOH-LAPTOP","project":"Demo Show","session":"5f2c9a1e","connection":3,"role":"primary","readOnly":false,"primary":null,"live":true,"liveCause":"operator","transportHz":20,"maxLineBytes":4194304,"features":["transport","lanes","moods","time","inspect","bake","audio","openAsset","watchers"],"serverProof":"f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5","t0":5123.456789,"rxMono":91234.567891,"rxWall":1792500000.123456,"txMono":91234.567902,"txWall":1792500000.123467}
{"v":1,"type":"role","role":"primary","readOnly":false,"reason":"promoted"}
{"v":1,"type":"bye","reason":"stopped","message":"StruKture's UNREAL BRIDGE was switched off"}
```
A watcher's welcome has `"role":"watcher","readOnly":true,"primary":{"host":"STAGE-PC","project":"Demo Show"}`.
`role` reasons (section 6): `promoted` (the primary left; this watcher drives the panel now), `taken-over` (another Unreal took
the panel; this one watches), `took-over` (this one took it, by a heartbeat hello's `takeOver`).
After `welcome`, in this order: one `transport` (`reason:"connect"`), the current `moods`, the current keys body (section 10).
The client may send its own `{"v":1,"type":"bye","reason":"closing the editor"}` before closing.

| bye reason | message |
|---|---|
| stopped | StruKture's UNREAL BRIDGE was switched off |
| closing | StruKture is closing |
| restarting | the UNREAL BRIDGE moved to another port or network |
| replaced | the same Unreal connected again |
| token-changed | StruKture has a new bridge token — pair again |
| silent | nothing heard for 20 s |

Before `stopped`, `closing`, `restarting` and `token-changed` StruKture sends one last `transport` (`reason:"stopping"`), so the
client knows the live state at the moment it was let go.

| error code | fatal | when | message | extra fields |
|---|---|---|---|---|
| auth-challenge | no | hello #1 with this machine's `tokenId` | — | `nonce` |
| auth | yes | wrong `tokenId`, wrong proof, first line not a hello | wrong token — copy it from StruKture › Settings › UNREAL BRIDGE | `retry:false` |
| auth-timeout | yes | handshake not finished in time | pairing did not finish in 4 s | |
| auth-wait | yes | address locked out | too many wrong tokens from this computer — try again in 60 s | `retryAfterSec` |
| auth-network | yes | peer off the arrival interface's subnet — at accept, or when Allow routed computers is switched off | (section 5) | |
| version | yes | good proof, `v` ≠ 1 | this StruKture speaks bridge protocol 1 | |
| busy | yes | 8 watchers already, and this one would watch — or would take the panel from a primary that has no room to watch | StruKture already has 8 Unreal computers watching | |
| too-big | yes | a line over the limit | a line over 4 MB (64 KB before pairing) | |
| bad-json | before pairing yes; after, the 5th in a row | not one strict JSON object in valid UTF-8, or nested deeper than 32 (section 4) | a line was not a JSON object StruKture can read | |
| bad-json | no (not counted) | the joined `inspectPart`s are not one strict JSON object in valid UTF-8, or nested deeper than 64 (section 12) | the inspect parts did not make a JSON object StruKture can read | `id` |
| read-only | no | a watcher sent a primary-only type | this connection is watching — only the Unreal that drives the panel can send `<type>` | |
| unknown-request | no | an answer to an id nothing waits for | no request `<id>` is waiting for an answer | `id` |
| no-lanes | no | `lanesRequest` for a kind StruKture has none of | StruKture has no lanes of that kind yet | `id` |
| no-audio | no | `audioRequest` for a song not offered | StruKture has not offered this song's audio — open the song in StruKture, or its file is missing there | `id` |
| audio-missing | no | the file is gone | the song's file is missing on StruKture's computer | `id` |
| audio-changed | no | size or SHA-256 differ from the song's fingerprint | the song's file on StruKture's computer is not the audio the song was made from — relink it in StruKture | `id` |
| audio-busy | no | a transfer to this client runs | another audio transfer is running — wait for it, or send audioCancel | `id` |
| audio-too-big | no | over 2 GiB | the song's file is over 2 GB | `id` |
| audio-read | no | a read failed | StruKture could not read the song's file: `<reason>` | `id` |
| show-running | no | `audioRequest` while StruKture sends the show; `<causes>` names what sends it (section 13) | StruKture is sending the show (`<causes>`) — ask for the audio again once it is stopped | `id` |

`id` echoes the request or audio id when there is one; `fatal:true` means StruKture closes after this line.

## 8. Clock sync

```json
{"v":1,"type":"time","id":17,"t0":5123.456789}
{"v":1,"type":"time","id":17,"t0":5123.456789,"rxMono":91234.567891,"rxWall":1792500000.123456,"txMono":91234.567902,"txWall":1792500000.123467}
```
- The client sends 8 `time` pings 100 ms apart after `welcome`, then one a second; StruKture answers at most 50 a second per
  connection. `rx*` is stamped when the line was read; **`tx*` is stamped as the reply enters the socket**, and replies are sent
  ahead of everything else queued.
- With `t3` = the client's clock at receipt: `rtt = (t3 − t0) − (txMono − rxMono)`;
  `offset = ((rxMono − t0) + (txMono − t3)) / 2`, so StruKture mono ≈ client clock + offset.
- Keep the sample with the smallest rtt among those of the **last 8 s** (or fit offset and skew over the min-rtt samples);
  the error is at most rtt/2 — under 0.5 ms on a wired LAN.
- `welcome` echoes the proof hello's `t0` with the same four stamps: it is the first sample. **Apply no transport until a sample
  exists** — hold.
- Report `clock {offsetMs, rttMs, samples}` in every heartbeat hello. StruKture shows how good the sync is, never the offset
  itself: its CLOCK reads `rttMs` and how far `offsetMs` moved over the last minute (`CLOCK RTT 0.42 ms · drift 0.30 ms in 60 s`).
  The offset's size only says where the two clocks started (`FPlatformTime::Seconds()` has a 2^24 s base), so any value is
  fine; MCP `unreal_status` keeps it for diagnosis.
- Example: `t0` 100.000000, `rxMono` 5000.000300, `txMono` 5000.000310, `t3` 100.000800 → rtt 0.790 ms, offset 4899.999905 s.

**In Unreal**: the client clock is `FPlatformTime::Seconds()` (monotonic, high resolution) — never `FDateTime::Now()`. Keep the samples of the last 8 s on the socket thread and hand the game thread the current offset.

## 9. Transport (StruKture → every paired client)

```json
{"v":1,"type":"transport","seq":4812,"monoSec":91234.567891,"wallSec":1792500000.123456,"positionSec":63.214587312,"playing":true,"rate":1.003,"live":true,"liveCause":"operator","stale":false,"durationSec":214.36,"loop":{"a":32.0,"b":48.0},"song":{"id":"song_3f9c1a2b4d5e","name":"Demo Song A"},"lanesVersion":"k1a2b3c4d","moodsVersion":"m9c0d1e2f","reason":"tick"}
```
- Sent every 50 ms (a 50 ms average on Windows' 15.6 ms timer) and at once on play, pause, seek (also while paused), loop,
  song, rate, TEST LIVE and stale changes; sent while paused and whether TEST LIVE is on or off.
- `seq` rises strictly within a connection; gaps are allowed. **Reset your last seq on every `welcome`.** Drop a `seq` ≤ the last.
- `positionSec`: the song position **heard** from StruKture's output at `monoSec` (the engine position while paused: where the
  music stops). There is no latency field to subtract. Right after a play, a seek or a loop wrap the new position is not heard
  yet: `monoSec` is then ahead of the moment the line is sent, by up to the output latency (at most 1 s), `positionSec` is the
  target, heard at `monoSec`, and `wallSec` moves with `monoSec`. Every later line until then says the same.
- `rate`: the exact playback speed (TEMPO and DECK SYNC pitch included), not a rounded percent.
- `loop`: `{a, b}` while the loop is on with both ends, else null. `song`: null with no song.
- `live`: TEST LIVE for Unreal. `liveCause`: `operator` (the operator or a model switched it), `startup` (StruKture just
  started: TEST LIVE always starts off), `bridge` (the bridge restarted).
- `stale: true`: StruKture's interface stopped pushing the playhead for 2.5 s while playing; StruKture holds `positionSec` there
  with `playing:false` (`reason:"stale"`) until it answers again.
- `lanesVersion`: the keys version of the last keys body (section 10); `moodsVersion`: of the last moods message.
- `reason`: `tick`, `connect`, `play`, `pause`, `seek`, `loop`, `song`, `rate`, `live`, `stale`, `stopping` — informative only:
  when two changes meet, one line carries them under one reason.
- **A seek, a loop wrap or a TEMPO step while playing** is one transport that stays `playing:true` (reason `seek`, or `rate`
  for a pure rate step) — never a `playing:false` frame at the old position between. A play from pause is reason `play`, with
  `monoSec` ahead as above; a pause is `playing:false` at the position where the music stops. A play from pause that also moves
  the playhead (a cue-and-play: Transport › Start, DECK SYNC or TC FOLLOW starting from pause, Lyrics ▶ PLAY) is one transport
  too: `playing:true` at the target with `monoSec` ahead (reason `play` — the play and the move meet in one line), never a
  `playing:false` frame first. A stop is one
  `playing:false` transport at 0 s.
- **A rate change while playing** holds nothing, or next to nothing. A DECK SYNC pitch ride — however many of its changes fall
  inside one output latency — goes on where the audio was, so `monoSec` is not ahead and `positionSec` runs on from what is
  heard. A TEMPO step restarts the audio at the position it had reached: `positionSec` runs on from there, with `monoSec` ahead
  by at most one render quantum (128 frames, about 3 ms) — the silence the restart really makes — and usually not at all.
- **A song switch:** from the moment StruKture resets the playhead for the next song until its engine holds that song, the
  transport stays the previous song, `playing:false`, held at the position it had reached. That lasts until the song's
  analysis is done — seconds for a song never analysed. If it was playing, that is one `pause` at the heard position, with no
  seek after it. StruKture then sends the new song's keys body and moods, then a transport with reason `song` for the new song
  at 0 s. While a switch runs, a transport never names the previous song at the new song's 0 s, or with the new song's
  `durationSec`. A switch whose song the engine never takes (its analysis fails) ends at once: the transport follows
  StruKture again — the engine's song, whose lanes StruKture plays, at the clock's position and `durationSec` (the new song's
  audio is in the clock) — exactly what StruKture's own outputs follow then.
- **Following**, with `tc` the client clock now and `offset` from section 8: while playing,
  `p = positionSec + rate × max(0, (tc + offset) − monoSec)` — hold at `positionSec` until `monoSec`, never extrapolate
  backwards; when `loop` is set and `p ≥ b` while `positionSec < b`: `p = a + fmod(p − a, b − a)`; clamp to `[0, durationSec]`.
  Paused: `p = positionSec`.
- **Jump or slew:** StruKture moves its playhead line only on a change (play, pause, seek, loop, song, rate) or a drift over
  3 ms, and every transport between lies on that line, so `p` from the newest transport is exact: apply it every frame. A plugin
  that smooths (to hide the step a new clock sample makes) may slew a difference under 20 ms between `p` and the position it
  shows by at most 3 % — 30 ms per second of play — while playing the same song; everything else is a jump: a difference of
  20 ms or more, `playing` or `song` or `rate` changed, and while paused. Never decide by `reason`.

**In Unreal**: keep the newest transport (by `seq`) where the game thread can read it; each frame, compute `p` from it with the clock offset and apply the lanes at `p`. A `transport` that arrives while the game thread is busy simply replaces the older one.

## 10. Lanes and moods

**Three kinds of feed body** (the schema is below; `kind` is in every body):

| kind | carries | `version` | where |
|---|---|---|---|
| `keys` | song, every lane's keys and constants, groups; `keysMoodBaked`/`constantMoodBaked`/`moodsExact`/`moodsUp` null; `moods` null | the keys version `k…` | the bridge, live, to every paired client |
| `baked` | everything, `keysMoodBaked` included, `moods` included | `v…` | the bridge, to the primary, right before a `bakeRequest`; MCP `get_lanes_feed {baked:true}` |
| `raw` | everything but `keysMoodBaked` (null) | `r…` | MCP `get_lanes_feed` default |

**On the wire** a body travels in parts:
```json
{"v":1,"type":"lanesBegin","version":"k1a2b3c4d","kind":"keys","keysVersion":"k1a2b3c4d","moodsVersion":null,"song":"song_3f9c1a2b4d5e","bytes":182345,"parts":4}
{"v":1,"type":"lanesPart","version":"k1a2b3c4d","i":0,"data":"{\"schema\":\"strukture.lanes.1\",\"kind\":\"keys\", … (up to 48 KiB of the body text)"}
{"v":1,"type":"lanesEnd","version":"k1a2b3c4d"}
```
- Concatenate the `data` strings in `i` order and parse the result: it is the body, byte for byte as StruKture built it. A
  baked body is also what `get_lanes_feed {baked:true}` answers; a keys body travels on the bridge only (MCP answers the raw
  body instead). Parts are split on character boundaries, at most 48 KiB of body text (UTF-8 bytes) each.
- `transport`, `time` replies and control lines may arrive between parts. A newer keys body cancels an older transfer:
  `{"type":"lanesEnd","version":"k…old","aborted":true}`, then the new `lanesBegin` — discard the aborted one.
- `bytes` is the body's UTF-8 size. StruKture refuses (and logs) a body over 16 MiB; the page never builds one over 4 MiB.
- **Versions are opaque** (FNV-1a over the UTF-16 code units of the JSON text, in hex, with a one-letter prefix). Echo them;
  never recompute them.
- With no song open the body has `song:null`, `lanes:[]`, `groups:[]` and still a real version.
- **Live preview** = the keys body whose version equals `transport.lanesVersion` **and** whose song equals `transport.song.id`,
  reshaped by the newest `moods` message — exact, what StruKture plays. A body's song is its `lanesBegin.song`, the same as the
  body's `song.id`; with no song both are null. A keys body plays only under a transport of its own song: whenever the versions
  or the songs differ, hold the last pose. When only the songs differ, send no `lanesRequest` — nothing newer exists. Two cases
  are such a hold: on a song change StruKture sends the new song's keys body first, so for a moment the transport still names
  the previous song (and its position) with the new body's `lanesVersion`; and a song whose lanes are over 4 MB as JSON never
  gets a keys body, so for that whole song the transport names it with the previous song's `lanesVersion`.
- **BAKE** uses the baked body the `bakeRequest` names (`lanesVersion`, `v…`), which StruKture pushes to the primary just before
  the request.
- `lanesRequest`: `{"v":1,"type":"lanesRequest","id":"l3","kind":"keys","have":"k1a2b3c4d"}` (`kind` `keys` or `baked`) →
  the body in parts, or `{"v":1,"type":"lanesUnchanged","id":"l3","version":"k1a2b3c4d"}`, or `error no-lanes`.

**The moods message** (to every paired client, on connect and whenever its `version`, `keysVersion` or `song` changes, at most
10 a second):
```json
{"v":1,"type":"moods","version":"m9c0d1e2f","keysVersion":"k1a2b3c4d","song":"song_3f9c1a2b4d5e","moods":[{"id":"moodlz3k1","name":"Chaos","color":"#ff8a3d","weight":0.3,"up":true,"mods":{"name:sm_cube8 › location z [0..300]":{"gain":1.6,"offset":-0.3,"invert":false}}}]}
```
`moods` is the stack in application order, every mood (weight 0 too), `mods` limited to the rows whose key is a `moodKey` of this
song's lanes (`applyMoods` never reads another key, so this is exact). `up` = weight > 0. `version` is the moods' own version
(`transport.moodsVersion`); `keysVersion` is the keys body (`transport.lanesVersion`) these moods were cut for, and `song` that
body's song id (null with no song). A stack or fader change sends a new `version`; a lane edit or a song change whose moods
are the same sends the message again with the same `version` and the new `keysVersion` and `song`. Apply the newest moods
message: `keysVersion` only says which body it was cut for, so never drop moods because it differs from the body you hold.
The message travels whole, in one line of at most 1 MiB; StruKture keeps the last moods that fit (section 20 says why in the
LOG) and sends none over that.

### 10.1 The feed body (schema `strukture.lanes.1`; field order fixed — the versions hash `JSON.stringify` output)

```json
{
  "schema": "strukture.lanes.1", "kind": "baked",
  "version": "v1a2b3c4d", "keysVersion": "k5e6f7a8b", "moodsVersion": "m9c0d1e2f",
  "evaluator": "strukture.eval.3",
  "project": { "name": "Demo Show", "fps": "30", "fpsRational": [30, 1], "df": false },
  "song": {
    "id": "song_3f9a1c2b7d4e", "name": "Demo Song A", "analysed": true, "durationSec": 204.875,
    "beatDur": 0.4838709677419355, "bpmExact": 124, "beatDurAt0": 0.4838709677419355, "detectedBeatDur": 0.4842,
    "tempoMap": [{ "start": 0, "bpm": 124 }, { "start": 96.774, "bpm": 128 }],
    "channel": "stereo", "tcOffset": "01:00:00:00", "tcOffsetSec": 3600,
    "audioPath": "D:\\Shows\\Demo Show\\Demo Song A\\source\\demo_song_a.mp3",
    "audio": { "file": "demo_song_a.mp3", "sha256": "3f9a…(64 hex)", "size": 8203117, "missing": false }
  },
  "lanes": [{
    "id": "kt1", "index": 0, "storedName": "SM_Cube8 › Location Z [0..300]", "name": "SM_Cube8 › Location Z [0..300]",
    "addr": "", "color": "#7dd8ff", "smooth": true, "moodKey": "name:sm_cube8 › location z [0..300]",
    "nameLink": { "node": "SM_Cube8", "group": null, "property": "Location Z", "range": [0, 300] },
    "sorted": true, "skipped": 0,
    "keys": [[0, 0.2, "smooth"], [4, 0.8, "bend:0.12349999"], [8, 0.5, "ease:1.5,0"], [12, 0.5, "linear"]],
    "constant": 0, "group": null,
    "keysMoodBaked": [[0, 0.14600000000000002, "smooth"], [4, 0.8540000000000001, "bend:0.12349999"], [8, 0.5, "ease:1.5,0"], [12, 0.5, "linear"]],
    "constantMoodBaked": 0, "moodsExact": true, "moodsUp": 1
  }],
  "groups": [{
    "id": "pg_…", "label": "Key Light Colour", "kind": "color", "linkKeyEdits": true,
    "components": [{ "id": "pc_…", "index": 0, "label": "R", "laneId": "kt12", "units": "", "authoredRange": [0, 1], "constantValue": 1 }],
    "colorSemantics": { "space": "sRGB", "alpha": "straight" }
  }],
  "moods": [{ "id": "moodlz3k1", "name": "Chaos", "color": "#ff8a3d", "weight": 0.3, "up": true, "mods": { "name:sm_cube8 › location z [0..300]": { "gain": 1.6, "offset": -0.3, "invert": false } } }]
}
```

The lane's mood-baked numbers are StruKture's own (`buildLanesFeed`, printed by `JSON.stringify`): Chaos at weight 0.3 with
gain 1.6 and offset −0.3 moves 0.2 to `0.2 + (clamp01(0.2 × 1.6 − 0.3) − 0.2) × 0.3` = 0.14600000000000002 and 0.8 to
0.8540000000000001; 0.5 and the constant 0 stay. Its target stays inside 0…1 over every segment (0.02 at 0.2, 0.98 at 0.8), so
no segment is cut into steps and `moodsExact` is true. With an offset of −0.2 the target would reach 1 at 0.75, inside the
first two segments: each would become 64 `linear` steps of a sixteenth of a beat (130 keys in all), and `moodsExact` false.

Song block: `song` null with no song. `analysed` false → `beatDur`, `bpmExact`, `beatDurAt0`, `detectedBeatDur`, `tempoMap`
null. `beatDur` = the lanes' beat at 0 s: `60 / tempoMap[0].bpm` with a map, else the analysis beat; `bpmExact = 60 / beatDur`;
`beatDurAt0` = `beatDur` (it describes 0 s only — with a `tempoMap` lane time is the map); `detectedBeatDur` = the analysis'
own beat. `tempoMap` ranges `{start, bpm}` (no anchors: lane time ignores them). `tcOffsetSec` = the song's TC offset at the
project rate — information only, never in curve time. `audioPath` = the source path on StruKture's computer (null when
missing), information only. `audio.sha256`/`size` from the song's fingerprint, or null.

Lane fields: `index` = position; `storedName` = the name as stored (`""` for an unnamed lane, then named only by its id);
`name` = as shown (`Track N` when unnamed); `smooth` = what a key without a mode plays (true smooth, false linear); `moodKey` =
what the moods match (`moodKeyOf`); `nameLink` = the `Actor › [Component ›] Property [lo..hi]` grammar parsed, or null;
`sorted` = the beats never decrease (else evaluate with the scan, never a binary search); `skipped` = keys left out because a
beat or value was not finite; `keys` = `[beat, value 0–1, mode]`, every key spelled exactly (section 10.2), the last one too, in stored
order; `constant` = what a keyless lane plays before the moods (its group component's constant, else 0); `group` =
`{id, componentId, componentIndex}` or null; `keysMoodBaked` = the keys with the moods that are up applied (exact where
`moodsExact`; where a mood clamps inside a segment that segment is straight 1/16-beat steps, as in the Notch bake; `[]` for a
keyless lane; null in keys/raw bodies, or when it would exceed 50 000 keys, or to keep the body under 4 MiB); `constantMoodBaked`
= `applyMoods(moodKey, constant)`; `moodsExact` = no mood clamped inside a segment (false also when `keysMoodBaked` is null);
`moodsUp` = moods with weight > 0 whose row for `moodKey` is not identity. A baked body's lane with `keysMoodBaked` null (over
50 000 keys, or dropped to fit 4 MiB) is baked from its `keys` with the body's `moods` applied (section 10.2) at every frame —
keyed per frame, or fitted within the request's `tolerance` — never from the keys alone, which would leave out the moods
StruKture plays; such a lane's self-check reference is the same keys-plus-moods (section 12).

Groups: one per parameter group (`float`, `vec2`, `vec3`, `vec4`, `color`), stored order; components with `laneId`, `index`,
`label`, `units`, `authoredRange` (what 0 and 1 stand for), `constantValue`; `colorSemantics` or null (sRGB → linear:
`c ≤ 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4`; alpha never converted).

Versions: `keysVersion = 'k' + fnv(JSON.stringify({schema, evaluator, project, song, lanes (without keysMoodBaked, constantMoodBaked, moodsExact, moodsUp), groups}))`;
`moodsVersion = 'm' + fnv(JSON.stringify(moods))`; `version` = `keysVersion` for a keys body, `'v' + fnv(keysVersion + '/' + moodsVersion)`
for baked, `'r' + fnv(…)` (the same input) for raw.

### 10.2 Evaluating a lane: strukture.eval.3 (the JS engine's grammar, to the bit)

- **Key**: `[beat, value, mode?]`; the mode belongs to the segment the key starts.
- **Mode selection**: `m = key[2]` when it is JS-truthy, else the lane default (`smooth`, or `linear` when `lane.smooth` is
  false). Falsy: null, absent, false, 0, "". Every other JSON value is truthy ([], {}, true, 1, 0.35).
- **Classification, in order**:
  1. `m` is exactly `linear`, `smooth`, `stepped`, `easein` or `easeout` (case-sensitive, whole string);
  2. **bend**: a string starting `bend:` whose rest, read by JavaScript's `Number()`, is finite — trim JS whitespace at both ends
     (U+0009–000D, U+0020, U+00A0, U+1680, U+2000–200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF); `""` is 0; an ASCII
     decimal `[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?` reads normally; `[+-]?Infinity` is ±∞; `0x`/`0X`/`0b`/`0B`/`0o`/`0O` integers
     (no sign; too large → +∞); anything else NaN (`1_0`, `inf`, `nan`, non-ASCII digits, `0x` alone). τ is clamped to [−1, 1];
     |τ| < 5e-4 is not a bend;
  3. **ease**: a string starting `ease:` whose rest splits on `,` into exactly 2 parts, each matching the ASCII decimal **in
     full** (no blank, sign-only, hex or Infinity), each clamped to [0, 3] (`1e999` → 3, `-1e999` → 0);
  4. anything else plays `linear` (`Linear`, `step`, `bend`, `smooth:x`, `constructor`, non-strings).
- **Segment k0 → k1 at beat b**: `stepped` → v0; else `t = (b − b0) / max(1e-6, b1 − b0)`, `v = v0 + (v1 − v0)·f(t)`:

  | kind | f(t) |
  |---|---|
  | smooth | `t*t*(3-2*t)` |
  | easein | `t*t*t` |
  | easeout | `1-pow(1-t,3)` |
  | bend, τ > 0 | `(1-τ)*t + τ*(1-pow(1-t,3))` |
  | bend, τ < 0 | `(1+τ)*t - τ*(t*t*t)` |
  | ease | `t*t*(3-2*t) + s0*(t*(1-t)*(1-t)) + s1*(t*t*(t-1))` |
  | linear | `t` |
- **A lane at beat b** (the scan is the reference): no keys → 0 (or the lane's `constant`); `b ≤ keys[0][0]` → `keys[0][1]`;
  else the first i ≥ 1 with `b ≤ keys[i][0]` → segment(keys[i−1], keys[i]); none → the last value.
- **Beats from seconds**: no tempo map → `s / beatDur`. With ranges `r[0..n)`: `beat = 0`; for each i, `end = r[i+1].start`
  (∞ for the last); if `s < end` → `beat + (s − r[i].start)·r[i].bpm/60`; else `beat += (end − r[i].start)·r[i].bpm/60`.
- **Moods** (after the keys are sampled), for each mood in order with weight > 0 that has a row for the lane's `moodKey`:
  `base = invert ? 1 − out : out; target = clamp01(base·gain + offset); out = out + (target − out)·clamp01(weight)`.
- **Mapping onto a property**: `lo + v·(hi − lo)`; an integer property takes the nearest whole number. Range precedence: the
  lane name's `[lo..hi]`, then the group component's `authoredRange`, then the plugin's default.
- **Lane names**: `Actor › Property [lo..hi]` or `Actor › Component › Property [lo..hi]`; separators `›`, `>`, `::`, `/` with any
  blanks around them; more than three parts fold the first ones into the actor; the range suffix `[lo..hi]`, `[lo,hi]` or
  `[lo to hi]` with plain decimals; loose matching keeps only a–z and 0–9 (so non-ASCII labels match exactly only); an actor label
  containing a separator cannot be linked by name.
- **Exact spelling** (what StruKture sends): a named mode as is; a bend `bend:` + τ in JavaScript shortest round-trip digits of
  the clamped τ, never rounded; an ease `ease:<s0>,<s1>` of the clamped pair in shortest digits; a falsy mode the lane default;
  anything else `linear`. The spelled string plays identically to the stored one.
- **C++ notes for the plugin**: gate with the regexes before parsing; read numbers with `std::from_chars` or `strtod` in the C
  locale — never `FCString::Atod`, `atof` or `std::stod` alone (they take `inf`, `nan`, hex floats and leading blanks).
- **Conformance**: `eval3_conformance.json` (made by StruKture's own JS engine) holds the answers; values agree within 1e-12, τ and
  slopes within 1e-15.

## 11. The heartbeat hello and bindings (Unreal → StruKture)

```json
{"v":1,"type":"hello","clientId":"5d0c6f9e-1b2a-4c55-9e1f-0a8b7c6d5e4f","app":"StruKture Link","plugin":"1.2.0","engine":"5.8.3","host":"STAGE-PC","os":"Windows 11","project":"Demo Show","level":"/Game/Maps/Main","levelVersion":"7","mode":"editor","role":"primary","takeOver":false,"fake":false,"live":true,"following":true,"playing":true,"song":"song_3f9c1a2b4d5e","lanesVersion":"k1a2b3c4d","moodsVersion":"m9c0d1e2f","applied":5,"missing":["kt9"],"problems":0,"feedErrMs":0.4,"appliedMonoSec":91234.512301,"appliedPositionSec":63.159112,"appliedAgoMs":16,"fps":59.9,"clock":{"offsetMs":-12.31,"rttMs":0.42,"samples":34},"bindingsRev":3}
```

| field | meaning |
|---|---|
| app, plugin, engine, host, os | the plugin's name and version, Unreal's version, the computer's name and OS |
| project, level, levelVersion | what Unreal has open; `levelVersion` is any string that changes on a level load or edit (the panel then says RE-READ) |
| mode | `editor`, `pie`, `game` or `ndisplay` |
| role, fake | section 6 — read from the pairing hello only |
| takeOver | section 6 — acts in any hello when it turns true (one hello per TAKE OVER press) |
| live | the plugin applies StruKture's lanes now |
| following | the plugin's Follow is on (it follows StruKture's playhead) |
| playing | the plugin's own view of the transport |
| song, lanesVersion, moodsVersion | the song id and the keys / moods versions it applies |
| applied, missing, problems | lanes applied; **StruKture lane ids** whose actor is not in the level (never actor text; at most 200 — StruKture keeps 200); lanes with a problem |
| feedErrMs | median over the last second of each new transport's `positionSec` minus the plugin's own extrapolation of the previous one — the health of the feed, not picture sync |
| appliedMonoSec, appliedPositionSec | when (StruKture's clock, through the offset) the game thread last applied values, and the song position it applied |
| appliedAgoMs | ms since the game thread last applied values, as of when this hello is sent — the hello keeps coming from the network thread while the game thread stalls, so a stalled editor shows here. It is the game thread's last apply **pass**, not its last change: a plugin that skips writing (or redrawing) unchanged values — a paused show — still counts each pass, at least once a second, or StruKture reads a long pause as an editor that stopped drawing (over 3000 ms) |
| fps | the editor's frame rate |
| clock | `{offsetMs, rttMs, samples}` from section 8 |
| bindingsRev | the `rev` of the last `bindings` line already sent on this connection, 0 before the first: never one still queued behind this hello (send the `bindings` first), and after a reconnect it starts over — 0 until a `bindings` line has gone out on the new connection |

StruKture truncates strings to 200 characters and arrays to 200 entries, strips control characters from text it shows, keeps
the latest hello per connection and computes `appliedErrMs = (appliedPositionSec − p) × 1000` — how far what Unreal applied was
from what StruKture's speakers played at that moment — where `p` is the position at `appliedMonoSec` on the stretch of
StruKture's playhead line that was current then (StruKture keeps the stretches of the last 3 s, at most 64), never on a newer
one. It is null (the panel shows `APPLIED —`) while StruKture is paused; when that stretch was not playing the hello's `song`;
when `appliedMonoSec` is older than the stretches kept; and for a hello applied within 0.5 s after a play, a pause, a seek
(a loop wrap too), a song change or a stale reached StruKture — Unreal may not have had that transport yet, and the old line
against the new one would measure the jump, not an error. Host text (host, project, level, missing actors' notes, asset
paths) is shown in the panel only, never in SHOW CHECK.

How StruKture reads the hello: it says *not drawing* only of a hello with `live:true` and `following:true`. The connection
strip turns amber when the hello's own `appliedAgoMs` is over 500 ms; the status, the TEST LIVE line and SHOW CHECK add the
hello's age to it and use 3000 ms. Follow off is reported as *not following*, whatever `appliedAgoMs` says. While TEST LIVE is
on, a hello with `following:true` and `live:false` is reported as *applies none of the lanes* once the shortest of its
`appliedAgoMs`, the time since it paired and the time since TEST LIVE went on is over 3000 ms, with StruKture's own reason:
no song open (`transport.song` empty), the playing song's lanes not with the bridge (the keys body's song is not
`transport.song`), or else the plugin itself.

**bindings** (primary; on change and after applying a new keys body; at most 5000 rows):
```json
{"v":1,"type":"bindings","rev":3,"song":"song_3f9c1a2b4d5e","lanesVersion":"k1a2b3c4d","rows":[{"laneId":"kt9","lane":"SM_Cube8 › Location Z [0..300]","target":"SM_Cube8 › StaticMeshComponent0 › RelativeLocation.Z","actor":"SM_Cube8","component":null,"property":"Location Z","lo":0,"hi":300,"rangeFrom":"name","integer":false,"groupId":null,"status":"ok","value":153.2,"note":""}]}
```
`status`: `ok`, `no-actor`, `problem`, `no-keys`, `unbound`. `rangeFrom`: `name` (the lane name's range), `group` (the
component's authoredRange), `explicit` (a binding made in the plugin), `suggested`, `default`. `value`: the value applied, in
the property's units, or null — the lane at the position applied with the moods applied, over `lo`..`hi` (the golden session's
Cube at 10 s: past its last key, 0.5, which the Chaos mood leaves as it is, so 150 over 0..300), not the property's own value
before a lane drives it (the 60 its `inspect` lists). `laneId` lets SHOW CHECK name StruKture's lanes, never Unreal's text.

## 12. Requests (StruKture → the primary) and their answers

Ids are StruKture's (`u` + a counter per run). One bake may be pending at a time. The plugin does heavy work (walking the level,
baking, importing audio) time-sliced off the game thread's frame budget, and keeps saying hello while it works. StruKture itself
refuses BAKE, a refreshing RE-READ and OPEN IN UNREAL while its transport plays with TEST LIVE on.

Requests reach the primary in the order StruKture made them. A `bakeRequest` waits behind the baked body it names, and any
request made while a `bakeRequest` still waits (a `bakeCancel`, an `openAsset`, an `inspectRequest`) is sent after it — also
when a second baked body was queued behind the first by then, and then after that body's `lanesEnd` too: a `bakeCancel` never
arrives before its `bakeRequest`.

A request's deadline (below: an `ack` in 5 s, an inspect in 20 s, a bake's 30 s without a word and 30 min in all) runs from
when its line is sent, not while it waits behind a baked body.

**Inspect** — deadline 20 s. The answer may be one `inspect` line, or (recommended over 48 KiB) `inspectBegin {id, bytes, parts}`,
`inspectPart {id, i, data}`, `inspectEnd {id}` with the same rules as lanes parts. The joined parts must make one strict JSON
object in valid UTF-8 (section 4), nested at most 64 deep; else `error bad-json` with the inspect's `id` (`the inspect parts
did not make a JSON object StruKture can read`, not fatal, not counted toward the 5). An unsolicited inspect (`id` null, after
a level change) is kept as `origin:"unreal"`.
```json
{"v":1,"type":"inspectRequest","id":"u5","filter":"","maxProperties":2000}
{"v":1,"type":"inspect","id":"u5","ok":true,"project":"Demo Show","level":"/Game/Maps/Main","levelVersion":"7","truncated":false,"propertiesListed":630,"propertiesMatching":630,"actors":[{"name":"SM_Cube8","label":"Cube 8","class":"StaticMeshActor","path":"/Game/Maps/Main.Main:PersistentLevel.SM_Cube8","mobility":"Movable","hidden":false,"components":[{"name":"StaticMeshComponent0","class":"StaticMeshComponent","root":true,"properties":[{"name":"Location Z","path":"RelativeLocation.Z","type":"float","value":120.0,"lo":null,"hi":null,"suggested":[-400,400],"integer":false,"keyable":true,"units":"cm","ambiguous":false,"note":""}]}]}]}
```
`label` is the actor as the Outliner shows it (what lane names use); `lo`/`hi` Unreal's own slider limits (UI/Clamp min and
max) or null; `suggested` the plugin's suggestion or null; `type` `float`, `int`, `bool` or `enum`; `ambiguous` = the actor has
this property name in two components (CREATE LANES then names `Actor › Component › Property`); `mobility` `Static`,
`Stationary` or `Movable` (a Static light cannot animate).

**Bake** — deadlines 30 s without a `bakeProgress` or `bakeReport`, 30 min in all; send `bakeProgress` at least every 10 s.
Recommended: a `bakeProgress` each time the bake reaches its next stage — its baked lanes in (held already, or after its
`lanesRequest`), its audio in (with `includeAudio`), its lanes bound — plus one every 5 s while a stage runs, so the panel
follows a short bake as well as a long one. The golden session's bakes do this (Appendix C.1); StruKture Link does too.
```json
{"v":1,"type":"bakeRequest","id":"u7","song":{"id":"song_3f9c1a2b4d5e","name":"Demo Song A"},"lanesVersion":"v1a2b3c4d","keysVersion":"k5e6f7a8b","moodsVersion":"m9c0d1e2f","assetName":"StruKture_Demo_Song_A","fps":29.97,"fpsRational":[30000,1001],"dropFrame":false,"startAt":"song","tcOffset":"01:00:00:00","tcOffsetSec":3600,"includeAudio":true,"audio":{"sha256":"3f9c…(64 hex)","size":9876543,"name":"Demo Song A.mp3","ext":"mp3","channel":"stereo"},"replace":false,"expect":null,"tolerance":1e-6,"moods":"baked"}
{"v":1,"type":"bakeProgress","id":"u7","progress":0.4,"stage":"baking lane 3 of 12"}
{"v":1,"type":"bakeReport","id":"u7","ok":true,"assetPath":"/Game/StruKture/StruKture_Demo_Song_A","revision":"3","lanesVersion":"v1a2b3c4d","fps":[30000,1001],"frames":6140,"startTimecode":"00:00:00:00","seconds":3.2,"moods":"baked","audio":{"included":true,"assetPath":"/Game/StruKture/Audio/DemoSongA","sha256":"3f9c…"},"worst":{"laneId":"kt3","maxError":4.5e-8,"atSec":27.03},"lanes":[{"laneId":"kt3","lane":"Cube › Location Z [0..300]","target":"SM_Cube8 › RelativeLocation.Z","laneKeys":5,"unrealKeys":19,"maxError":4.5e-8,"atSec":27.03,"selfCheck":"ok"}],"skipped":[{"laneId":"kt4","lane":"Track 4","why":"names no actor"}],"selfCheck":{"frames":6140,"maxError":4.5e-8,"atSec":27.03,"passed":true,"reference":"keysMoodBaked"},"notes":["PointLight1 is Static: set the light to Movable, or it will not animate"]}
```
- `lanesVersion` names the baked body (pushed just before). The plugin answers `stale-lanes` only when it does not hold that
  body after asking for it (`lanesRequest {kind:"baked"}`).
- `fps` + `fpsRational` + `dropFrame`: from TIMECODE (23.976 → [24000,1001]; 24 → [24,1]; 25 → [25,1]; 29.97 NDF → [30000,1001];
  29.97 DF → [30000,1001] with `dropFrame`; 30 → [30,1]) or the panel's explicit choice (48, 50, 59.94 → [60000,1001], 60).
- `startAt`: `song` — the sequence starts at 00:00:00:00 at the song's start; `timecode` — it starts at the song's TC offset
  (`tcOffset`), so it lines up with StruKture's TIMECODE OUT when Unreal chases it. The report echoes `startTimecode`.
- `audio` null when `includeAudio` is false; `channel` is always `stereo` in protocol 1 (a timecode-side song cannot include audio).
- **INCLUDE AUDIO, and the audio cannot go in:** a bake with `includeAudio` whose audio cannot be put into the sequence —
  Unreal's importer refuses the file, or the file never arrived (section 13) — still bakes the lanes, and its `bakeReport` is
  `ok:true` with `"audio":{"included":false,"assetPath":null,"sha256":null}` and a `notes` entry that says why (StruKture
  Link's, for example: `importing <file> failed (the bake goes on without audio)`). Never `ok:false` for that: the lanes baked.
  StruKture takes it as a good bake without audio: the panel's report has the line `no audio` and Unreal's note under the
  report (`Unreal: …`), the LOG has the note as a warning, MCP `unreal_bake` answers `audio.included` false with the note, and BAKE's
  stamp records the sequence as baked without audio.
- `replace` false and the asset exists → `{"ok":false,"code":"exists","assetPath":…,"existing":{"songId":"song_…","songName":"Intro","project":"Demo Show","bakedAt":"2026-10-20T14:02:11Z","lanesVersion":"v…","editedInSequencer":true,"revision":"3"},"message":"…"}`.
  StruKture then asks REPLACE? showing that metadata, and on yes sends a **new** `bakeRequest` (new id, lanes flushed again) with
  `replace:true` and `expect:{"assetPath":…, "revision":"3"}`; the plugin replaces it (rule below), keeping the old one as
  `<name>_prev`.
- **`replace` and `expect`:** a `bakeRequest` with `replace:false` always has `expect:null`; one with `replace:true` always
  carries `expect {assetPath, revision}` — the `assetPath` and `existing.revision` of the `exists` answer it replaces, with
  `revision` `""` when that answer had no `existing.revision` (a sequence StruKture Link did not bake, for example). StruKture
  never sends `replace:true` with `expect:null`. The plugin replaces only the asset at `expect.assetPath` while it is at
  `expect.revision` (`""` = it has no revision); otherwise it answers `exists` again with its current `existing` metadata.
- A REPLACE `bakeRequest` is always for the same song (`song.id`) and `assetName` as the request that got the `exists` answer: a
  song change drops the question in StruKture, and REPLACE is refused once the operator renamed ASSET or another song is
  active (an `exists` that arrived after a song change), so `expect.assetPath` always names the path the plugin reported for
  that `assetName`.
- Every `bakeRequest`'s baked body (`lanesVersion`) is of the request's own `song.id`: StruKture asks nothing when the active
  song changed while that body was being sent, and sends `bakeCancel` at once for a bake whose song changes as its request goes
  out.
- The plugin accepts `assetName` only as `^[A-Za-z0-9_-]{1,64}$` and writes only inside its own folder.
- **`tolerance`** (StruKture sends `1e-6`): the most the sequence may differ from the reference at any frame, in lane value — a
  share of the lane's range, `hi − lo`. Key placement and reduction keep every frame within it.
- **`maxError`** (each lane, `worst`, `selfCheck`): the largest difference, over the frames checked, between what the sequence
  plays and the reference, as a share of the lane's range: `|(value − lo) / (hi − lo) − reference|`, never in the property's own
  units (StruKture shows it as a percentage); an integer property's rounding to whole numbers is not counted (compare the value
  before it is rounded). `atSec`: the song second of that frame. `frames`: the sequence's frames, both ends counted —
  `floor(song.durationSec × fps) + 1` (6001 for a 200 s song at 30 fps); `selfCheck.frames`: the frames checked
  (every frame of the sequence); `selfCheck.passed`: `selfCheck.maxError` ≤ `tolerance`.
- `selfCheck.reference`: what the frames were compared against — `keysMoodBaked` (the mood-baked keys; for a lane whose
  `keysMoodBaked` is null, its keys with the body's moods applied, section 10.1) or `keys` (the keys alone, a plugin that does
  not read the moods).
- `moods`: `baked` (every baked lane has the moods that are up: its mood-baked keys, or its keys with the moods applied),
  `none-up` (no mood is up for a baked lane), `raw` (the keys without the moods — StruKture then says the plugin does not read
  them).
- `ok:false` codes: `exists`, `cancelled`, `no-lanes`, `stale-lanes`, `no-level`, `busy`, `audio-failed`, `error`; `message` says why.
  StruKture still reads `audio-failed` (its panel says `the song's audio did not import`), but a bake whose lanes baked never
  sends it: audio that cannot go in is the `ok:true` report above.
- An unsolicited `bakeReport` (a bake from the plugin's own UI) is kept as `origin:"unreal"`.

**Open asset and cancel** — deadline 5 s:
```json
{"v":1,"type":"openAsset","id":"u9","assetPath":"/Game/StruKture/StruKture_Demo_Song_A"}
{"v":1,"type":"bakeCancel","id":"u10","bake":"u7"}
{"v":1,"type":"ack","id":"u9","ok":true}
{"v":1,"type":"ack","id":"u9","ok":false,"error":"no asset at /Game/StruKture/StruKture_Demo_Song_A"}
```
A reply to an id nothing waits for → `error unknown-request`. An `ack` that arrives after the 5 s deadline still counts (no
`unknown-request` for it; StruKture's LOG says it came late): `ok:true` settles the request as done — for a `bakeCancel`, the
bake it names ends as cancelled if it is still running, so BAKE is free — and `ok:false` settles it as refused.

**`bakeCancel`** names the bake to stop in `bake`. An `ack` with `ok:true` to it **ends that bake**: StruKture marks the
`bakeRequest` failed with code `cancelled` at once, so BAKE is free again. Send that ack only once the bake has stopped and
nothing is half-written. A bake that cannot stop within the 5 s (an audio import, a package save) still sends its `ok:true` ack
once it has stopped — late, it still ends the bake — or answers `ok:false` and ends the bake with its own `bakeReport`
`{ok:false, code:"cancelled"}`. If the plugin cannot cancel — no such bake, or it already finished — it answers `ack`
`ok:false` with an `error`, and the bake still ends with its own `bakeReport`. A `bakeReport` `{ok:false, code:"cancelled"}`
sent after the ok ack is still taken (stored, no `unknown-request` error) but changes nothing.

## 13. Audio (primary only)

```json
{"v":1,"type":"audioRequest","id":"a1","song":"song_3f9c1a2b4d5e","offset":0}
{"v":1,"type":"audioBegin","id":"a1","song":"song_3f9c1a2b4d5e","name":"Demo Song A.mp3","ext":"mp3","mime":"audio/mpeg","size":9876543,"sha256":"3f9c…","channel":"stereo","offset":0,"chunkBytes":49152,"chunks":201}
{"v":1,"type":"audioChunk","id":"a1","seq":0,"offset":0,"bytes":49152,"data":"<base64>"}
{"v":1,"type":"audioEnd","id":"a1","size":9876543,"sha256":"3f9c…","seconds":1.31}
{"v":1,"type":"audioEnd","id":"a1","aborted":true,"reason":"show-running"}
{"v":1,"type":"audioCancel","id":"a1"}
```
- **When to ask:** only when the song's audio is needed — for a `bakeRequest` with `includeAudio`, whose `audio.sha256` names
  the file. Keep the file by its SHA-256 and never ask again for a sha256 you hold: a bake that names it uses that copy.
  StruKture serves any offered song it is asked for, so this is the client's rule (StruKture Link follows it).
- Only songs StruKture offered are served (the page offers the active song when its file is there, it has a fingerprint and it
  is stereo), so a client can never name a path. The file is hashed first; it is sent only when its size and SHA-256 equal the
  song's fingerprint.
- Refused with `show-running` while StruKture sends the show: the transport plays, ROUTING streams, a timecode output sends a
  running clock, or a Resolume arm is live. A timecode output counts only while its clock runs: a stopped frame held under HOLD
  is no show. The message names what sends it — `StruKture is sending the show (<causes>) — ask for the audio again once it is
  stopped`, `<causes>` joining with `, ` any of `the transport plays`, `ROUTING streams`, `MTC out is sending`, `Art-Net
  timecode out is sending`, `Art-Net trigger out is sending`, `LTC out is sending`, `a timecode output is sending`, `a Resolume
  arm is live` — to show the operator; decide by `code` alone. A running transfer is aborted (`audioEnd aborted`, `reason`
  `show-running`, `cancelled`, `stopped` or `disconnected`). The show can run while the transport is paused (ROUTING streaming a live input, for example), and no message carries that
  state: after a refusal wait 2 s before asking again and double the wait after each further refusal, up to 30 s (each
  refusal is a line in StruKture's LOG); a transport going from playing to paused is a good moment to ask again at once. Or
  bake without audio: `ok:true`, `audio.included` false and a note why (section 12) — as for a file Unreal cannot import.
- One transfer per client; standard base64 with padding; chunks in order with transports between them; 8 MiB/s at most.
- `offset` resumes a transfer. Mime by extension: mp3 audio/mpeg, wav audio/wav, aif/aiff audio/aiff, flac audio/flac, m4a
  audio/mp4, ogg audio/ogg, else application/octet-stream. Cache the file by its SHA-256 (`<sha256>.<ext>`).

## 14. The beacon (UDP 47939)

```json
{"v":1,"type":"beacon","app":"StruKture","host":"FOH-LAPTOP","project":"Demo Show","version":"0.41.0","build":"155","bridgePort":47930,"address":"192.168.1.5","interface":"Ethernet 2","session":"5f2c9a1e","tokenId":"260fd394","clients":1,"seq":1234}
```
- Once a second (0–100 ms jitter); once a primary is paired, once every 10 s; back to once a second for 2 minutes after it leaves.
- Sent to the directed broadcast of the chosen adapter (ALL ADAPTERS: of every up adapter that is wired and has no gateway —
  never Wi-Fi or virtual ones), and to `127.0.0.1:47939` (THIS COMPUTER ONLY: there alone). One datagram per target, under
  1200 bytes (project cut to 80 characters). `address` is the interface it left on (`127.0.0.1` for the copy to
  127.0.0.1): connect to `address:bridgePort`.
- **On StruKture's own computer the discovery files are the way, not the beacon** (section 3): connect to `127.0.0.1` at the
  port `unreal-bridge.json` gives. The copy to `127.0.0.1:47939` is one unicast datagram, and Windows hands a unicast datagram
  to only one of the sockets bound to UDP 47939 (`AsReusable()` makes them share the port, not the datagram): with StruKture
  Link and another program (the fake client) listening on that computer, only one of them hears it. A plugin that pairs
  through the files need not listen for beacons.
- It never carries the token. `tokenId` lets a client holding a token pick the right StruKture and know when its token is stale.
  A beacon is not authenticated — any program on the network can send one with any `tokenId` — so it names a token, not a
  computer. Pick by `tokenId` only after listening at least **11 s** (with an Unreal driving its panel StruKture beacons only
  every 10 s, so a copy can be heard first), and only one StruKture:
  - **One `session` heard at `127.0.0.1`** is the StruKture on this computer: connect to `127.0.0.1:bridgePort`, whatever other
    addresses or sessions carried the `tokenId`. Its bridge always listens on 127.0.0.1, and no other computer can sit between
    two programs on one (a beacon from another computer that says `127.0.0.1` can only send the plugin to this computer).
  - Otherwise, only when one `session` at one network address carried it. When beacons with your `tokenId` come from more than
    one `session`, or from one `session` at more than one network address, show them by computer and address and let the
    operator choose, or type the address.

  A copy heard alone — StruKture's own beacon off, or not reaching this computer — looks like the real one: the sure pick is an
  address the operator typed or chose (and the plugin remembers), or StruKture's own computer through its files.
- Receiving (verify on the Unreal PC): an `FSocket` from `FUdpSocketBuilder(...).AsNonBlocking().AsReusable().WithBroadcast().BoundToPort(47939)`
  on a worker thread. Drop a datagram over 1500 bytes, or whose text does not contain `"app":"StruKture"`, before parsing it;
  depth-check before `FJsonSerializer`. List every StruKture heard.

**In Unreal**: the receiver above runs on its own thread (an `FRunnable`, or `FUdpSocketReceiver`); bind it with `BoundToPort(47939)` on every address (`FIPv4Address::Any`). On the Unreal computer the firewall must let **Unreal Editor** receive UDP 47939, or the list stays empty — connecting to a typed address needs nothing there. Beacons stay inside one subnet: across a router or a VLAN, type the address.

## 15. When the link drops (client rules)

- **Lost link** — the socket closed, no `transport` for 3 s, any `bye`, or a new `session` whose first transport has `live:false`
  with `liveCause` `startup` or `bridge`: keep extrapolating for at most 1 s, then **hold the last pose** and show a banner
  ("StruKture link lost — holding"). Restore the actors only when TEST LIVE goes off with `liveCause:"operator"` (or the plugin's
  own release control).
- **Reconnect** with backoff 2, 4, 8 s, then every 10 s; after `auth-wait` wait `retryAfterSec`; after a fatal `auth` with
  `retry:false` stop until the token is edited. A new `session` resets seq, clock samples and held bodies. The bridge may come
  up some seconds after StruKture starts: while its switch is on, StruKture tries a start that failed because the adapter was
  not up (the show switch without power, a cable out), the port was held or listening failed again every 5 s until it listens.
- **Lanes and transport out of step** (a song change, a song whose lanes never come): while `transport.lanesVersion` differs
  from the keys body you hold, or `transport.song.id` differs from that body's song, hold the last pose (section 10). If the
  versions differ and no `lanesBegin` for `transport.lanesVersion` has started within 1 s, send `lanesRequest {kind:"keys"}`;
  when only the songs differ, send none.
- `stale: true` → hold.
- Apply no transport before the first clock sample (section 8).

## 16. Errors and closing

The `bye` reasons and the error codes, with their messages, are the two tables of section 7. What the plugin does with them:

- An `error` with `fatal:true` is the last line StruKture sends: it closes after it. Show its `message` to the operator as it is (the messages are written for them) and do not apply anything it might have sent before.
- `fatal:false` errors (`read-only`, `unknown-request`, `no-lanes`, the `audio-*` codes, `show-running`) leave the connection up; `id` names the request or audio id when there is one.
- `retry:false` (a wrong token or proof): stop reconnecting until the operator edits the token. `auth-wait`: wait `retryAfterSec`. Every other closing: reconnect with the backoff of section 15.
- A `bye` from StruKture (`stopped`, `closing`, `restarting`, `token-changed`) comes after one last `transport` with `reason:"stopping"`: hold the last pose (section 15). `replaced` means this same Unreal connected again — the old connection just stops. `silent` means StruKture heard nothing for 20 s.
- Before you close, send `{"v":1,"type":"bye","reason":"<why, for the LOG>"}`, then close the socket. Never half-close.
- Bad lines cost: before pairing one bad line closes the connection; after pairing the 5th line in a row StruKture cannot read does (a line that is not one strict JSON object in valid UTF-8, or is nested deeper than 32, counts as one, section 4).

## 17. Networks, firewalls, Windows and macOS

**StruKture's computer (Windows).** The bridge listens on the adapter the operator picks in Settings › UNREAL BRIDGE › Network (a wired adapter with no gateway is suggested), on ALL ADAPTERS, or on THIS COMPUTER ONLY (127.0.0.1). An install for all users adds a firewall rule for StruKture on every network profile. Otherwise, the first time the bridge listens on a network adapter, Windows Defender Firewall asks whether StruKture may communicate: the operator ticks **Private**, and **Public** too when the show network is listed as Public (a switch with no internet often is). StruKture's LOG warns when the chosen adapter is on a Public network, and SHOW CHECK says so. The Mac version of StruKture's bridge is on hold.

**The Unreal computer.** Connecting out to StruKture (TCP) needs no firewall prompt. Receiving the beacon (incoming UDP 47939) needs **Unreal Editor** allowed through the firewall (Windows: Windows Security › Firewall & network protection › Allow an app through firewall; a Mac running Unreal: macOS may ask whether Unreal Editor may accept incoming connections — allow it). Without it the list of StruKture computers stays empty; typing the address still works.

**The network.** IPv4 only. StruKture accepts a peer only from the subnet of the adapter it arrived on, unless the operator ticks **Allow routed computers** (an Unreal behind a router or a VPN); otherwise `auth-network` — also, at once, for one already paired when the tick is taken off. Beacons are directed broadcasts and stay inside one subnet. Fixed addresses on the show network avoid a moved address; StruKture follows its own adapter's new address within 10 s and says so in its LOG. On a wired network the clock round trip stays well under 5 ms; Wi-Fi and busy networks make the sync wobble.

## 18. Security

- **The token never travels**: not in a hello, the beacon, `mcp.json`, StruKture's LOG or any MCP answer. The client proves it holds it with HMAC-SHA256 over a fresh nonce from each side (section 5); a recorded session cannot be replayed.
- **`serverProof` stops a StruKture that does not hold the token**: a plugin that applies or bakes anything before it has checked `serverProof` can be driven by any program on the network that answers on the port. Check it first; on a mismatch close, apply nothing and tell the operator.
- **What `serverProof` does not do**: it proves that the pairing reached a StruKture holding the token, not that every later line comes from it. Nothing after pairing is signed, and neither proof names an address, so a program on the show network that sits in the middle — it sends a beacon with the real `tokenId` and its own address, and relays the pairing to the real StruKture — passes `serverProof` and can then read the session and inject lines (a transport, lanes, a `bakeRequest`). Pick StruKture by an address the operator knows — typed, or chosen by the operator from the list and remembered — and keep the show network to the show. StruKture reached at 127.0.0.1 — through its discovery files on its own computer, or a beacon heard at 127.0.0.1 — is the one on the plugin's computer: no other computer can sit in between. A beacon picked on its own at a network address is only as sure as section 14's rule: heard for at least 11 s, one session at one address; a copy heard while StruKture's own beacon does not reach the plugin still passes it.
- **The session itself is clear text**: the playhead, the lanes, the moods, the level's actor and property names and the song's audio cross the show network unencrypted, as OSC and Art-Net do. Keep the show network to the show; the operator makes a NEW TOKEN after a guest computer was on it.
- **Refusing strangers** is StruKture's job (lockouts per address, at most 2 pending connections per address and 16 in all, the subnet rule) — the plugin only has to stop retrying after `retry:false`.
- **Parse defensively**: StruKture's lines are at most 1 MiB, a beacon datagram under 1200 bytes. Drop a datagram over 1500 bytes or without `"app":"StruKture"` unparsed; check depth and size before `FJsonSerializer`.
- **Bake into your own folder only**: accept `assetName` only as `^[A-Za-z0-9_-]{1,64}$`, write only inside the plugin's own content folder, refuse a `replace:true` that has no `expect`, replace only the asset and revision `expect` names, and keep the replaced asset as `<name>_prev`.
- **Audio**: StruKture sends only the audio of songs it offered, after checking the file's size and SHA-256 against the song's fingerprint. Check the SHA-256 of what you received against `audioBegin.sha256` before you import it, and cache it by that hash.

## 19. The fake client

`unreal_bridge_fake.py` (Python 3.8 or later, standard library only) pretends to be Unreal: run it on the Unreal computer first, with the bridge on in StruKture. It finds StruKture by its beacon (or `--host`), pairs with the token's challenge, checks `serverProof`, syncs the clock, follows the playhead, reads the lanes and the moods, binds them against a small fake level (SM_Cube8, a Static PointLight1, a camera, BP_Strobe), answers RE-READ, BAKE and OPEN IN UNREAL, fetches the song's audio while StruKture is stopped, and ends with a summary and, with `--check`, its checks. It says `fake:true` in its hello: StruKture labels it **TEST CLIENT**, never stamps its bakes and SHOW CHECK ignores what it reports. It watches unless `--primary` asks to drive the panel, and a real Unreal that asks to drive takes the panel from it.

The token: `--token`, else the `STRUKTURE_BRIDGE_TOKEN` environment variable, else StruKture's own `unreal-bridge.json` when the run is aimed at the StruKture on this computer — `--host` names this computer, or there is no `--host` and that file says StruKture's bridge is running here — else it asks. It never prints the token; its second line says where the token came from, with its `tokenId` (so a StruKture installed on the Unreal computer never lends its token to a run aimed at the show's StruKture unseen). Prefer the environment or the prompt over `--token` (a command line is visible to other programs).

Without `--host`, on StruKture's own computer — its `unreal-bridge.json` says its bridge runs with the token — the fake connects to `127.0.0.1` at that file's port at once, with no beacon: on one computer the discovery files find StruKture, not the beacon (with StruKture Link listening there, Windows hands StruKture's beacon to it alone, section 14). Otherwise it listens for beacons for 11 s, all of it — a StruKture with an Unreal driving its panel beacons only every 10 s, so a copy of its beacon sent from another computer is heard beside the real one. It picks only what one StruKture alone answered for: a session heard at `127.0.0.1` it reaches at `127.0.0.1`; two StruKture sessions with that `tokenId`, or one session heard at two network addresses (a beacon is not authenticated, section 14), and it asks for `--host`. A copy heard alone (StruKture's own beacon off, or not reaching this computer) cannot be told from the real one: when in doubt, give `--host`.

During a bake it keeps sending `bakeProgress` (every 5 s while the song's audio comes, and while it checks every frame). After a `show-running` refusal it says what StruKture names as sending the show and asks for the audio again after 2 s, then twice as long after each further refusal, up to 30 s, and at once when StruKture pauses (section 13). It answers `bakeCancel` with `ack` `ok:true` only once its bake has stopped; a bake that has not stopped 4 s after the cancel is answered `ok:false` and ends with its own `bakeReport` `cancelled`.

```powershell
$env:STRUKTURE_BRIDGE_TOKEN = '<the token>'
python unreal_bridge_fake.py --discover                                  # every StruKture heard in 11 s
python unreal_bridge_fake.py --primary --seconds 30 --check --audio      # the full check, StruKture stopped first
python unreal_bridge_fake.py --host 192.168.1.5 --port 47930 --primary --seconds 10 --json
python unreal_bridge_fake.py --wrong-token --check                       # a wrong token must be refused
python unreal_bridge_fake.py --conformance eval3_conformance.json        # the fixture through the fake's evaluator
```

| Option | What it does |
|---|---|
| `--discover` | list every StruKture beacon heard in 11 s (computer, project, version, each address it was heard at, whether its `tokenId` matches your token), and this computer's own StruKture bridge from its `unreal-bridge.json`, then exit |
| `--host`, `--port` | StruKture's address and the bridge port (default: this computer's StruKture when its `unreal-bridge.json` says its bridge runs with your token, else the StruKture whose beacon carries your token's `tokenId`; port 47930) |
| `--token` | the bridge token (better: `STRUKTURE_BRIDGE_TOKEN`, or let it ask) |
| `--client-id` | this fake's client id (default: one per computer, `fake-` and 12 hex digits of the computer name's SHA-1) |
| `--primary`, `--take-over` | ask to drive the panel (default: watch); take it from the Unreal driving it (`takeOver:true` in the pairing hello only) |
| `--seconds` | run this long after pairing (default: until Ctrl+C) |
| `--audio`, `--cache DIR`, `--fetch-audio DIR` | fetch the song's audio while StruKture is stopped (needs `--primary`); keep it as `<sha256>.<ext>` — a check of the audio path: a plugin asks only for a bake with INCLUDE AUDIO (section 13) |
| `--level`, `--bake-exists`, `--fail-bake` | the fake level's path; answer every BAKE without REPLACE with `exists`; answer every BAKE with an error |
| `--wrong-token` | pair with a random token and expect to be refused |
| `--check` | end with the checks; exit 1 when one fails |
| `--json`, `--verbose`, `--quiet` | one JSON object a line (the summary last); say more; say only problems and the summary |
| `--conformance FILE` | run `eval3_conformance.json` through the fake's evaluator, then exit |
| `--beacon-port` | the beacon's UDP port (default 47939) |

Sample output, captured against the Python reference server of StruKture's tests on one computer (`MiniServer` in `scripts/tests/test_unreal_bridge_fake.py`, hence `--host 127.0.0.1` and build `mini`, the token in `STRUKTURE_BRIDGE_TOKEN`): first `--primary --seconds 4 --check --audio` with the song paused, then playing for 1.5 s, then paused; then `--wrong-token --check`.

```
[   0.000] StruKture bridge fake 1 — pretending to be Unreal, with no Unreal (it only checks the network, the token and the protocol)
[   0.008] token — from STRUKTURE_BRIDGE_TOKEN (tokenId 260fd394)
[   0.048] connected to 127.0.0.1:57121 in 10.5 ms — pairing
[   0.070] paired — StruKture 0.41.0 (build mini) on MINISERVER, project Golden — driving the panel
[   0.070] transport — paused at 12.000 s, TEST LIVE on
[   0.071] lanes kt3st0001 — "Test Song", 20.0 s, 3 lanes (3 with keys), 0 groups
[   0.071] bindings — 2 bound (SM_Cube8 › Location Z [0..300], PointLight1 › Intensity [0..20000]), 1 with no actor in the fake level
[   0.078] audio — Test Song.mp3, 0.2 MB in 0.01 s (30.7 MB/s), sha256 matches
[   0.788] transport — playing at 1.000×, 12.000 s, TEST LIVE on
[   0.826] clock — offset +0.012 ms, round trip 0.13 ms (best of 9)
[   2.289] transport — paused at 13.501 s
[   4.075] SUMMARY — paired yes; transports 83 (longest gap 51 ms, seq gaps 0); clock offset +0.012 ms, best round trip 0.13 ms; extrapolation 0.0 ms median; lanes kt3st0001 (3 lanes); inspect 0; bake 0; audio ok
[   4.075] CHECKS — all passed

[   0.000] StruKture bridge fake 1 — pretending to be Unreal, with no Unreal (it only checks the network, the token and the protocol)
[   0.056] connected to 127.0.0.1:57121 in 0.7 ms — pairing
[   0.086] refused as expected — the wrong token was turned away: refused — StruKture says: wrong token — copy it from StruKture › Settings › UNREAL BRIDGE
[   0.086] SUMMARY — paired no; the wrong token was refused, as it should be
[   0.086] CHECKS — all passed
```

The checks (`--check`): **paired**; **serverProof** right; **lanes** — a keys body within 2 s of the welcome; **transport cadence** — 15 or more a second; **longest gap** — 250 ms or less; **seq rising** — strictly; **clock** — 4 or more samples, best round trip 50 ms or less; **extrapolation** — while StruKture played, each new transport against the fake's own extrapolation of the one before: median 2 ms or less, worst 20 ms or less; **one-way delay** — median 20 ms or less; with `--audio`, **audio sha256** — the song's audio, its SHA-256 matching. A check that could not run (StruKture never played, no song open) is reported but does not fail. With `--wrong-token`, the one check is **refused** — the wrong token turned away with `auth`.

| Exit code | Meaning |
|---|---|
| 0 | ok — every check passed, or (without `--check`) paired |
| 1 | a check failed |
| 2 | refused, a wrong `serverProof`, or closed early |
| 3 | could not connect, no beacon, or no beacon whose `tokenId` matches (it never guesses between two StruKture computers, or between two addresses of one) |
| 4 | no transport within 3 s of the welcome |
| 5 | bad arguments or no token |

When the beacon is heard but the TCP connection times out, the fake says so: StruKture's firewall on that computer blocks the bridge port (section 17).

## 20. What StruKture's LOG shows

Every network event of the bridge is one plain line in StruKture's LOG under `unreal` — the operator's view of what the plugin does. The lines below are StruKture's own (written natively); the plugin needs none of them, but its messages to the operator should agree with them. The Mac lines are for the Mac version of StruKture's bridge, which is on hold.

Never the token, never a claimed host name before pairing (only the address), host names quoted after pairing. MB = 1 048 576
bytes, one decimal.

Start and stop:
- info `UNREAL BRIDGE on — listening on Ethernet 2 192.168.1.5 and this computer, port 47930`
- info `UNREAL BRIDGE on — listening on every adapter, port 47930 (reach it at 192.168.1.5 or 10.0.0.3)`
- info `UNREAL BRIDGE on — this computer only (127.0.0.1:47930)`
- error `UNREAL BRIDGE could not start — port 47930 is already in use on this computer (another StruKture, or another program). Choose another port in Settings › UNREAL BRIDGE and type the same one in StruKture Link.`
- error `UNREAL BRIDGE could not start — port 47939 is the bridge beacon's. Choose another port in Settings › UNREAL BRIDGE.`
- error `UNREAL BRIDGE could not start — the network adapter Ethernet 2 (192.168.1.5) is not up. Plug it in, or choose another network in Settings › UNREAL BRIDGE.`
- error `UNREAL BRIDGE could not start — StruKture could not listen on 192.168.1.5:47930. Choose another port or network in Settings › UNREAL BRIDGE.`
- error `UNREAL BRIDGE could not start — no network is chosen. Pick the show network in Settings › UNREAL BRIDGE › Network.`
- (a start that failed because the port is in use, the adapter is not up or listening failed is tried again every 5 s while the
  switch is on, and at once when the operator presses ↻ REFRESH NETWORKS in Settings › UNREAL BRIDGE; its line stays one LOG
  line, counted ×N)
- info `UNREAL BRIDGE — Ethernet 2 now has 192.168.1.7 (it had 192.168.1.5) — listening there; StruKture Link may need the new address`
- warn `UNREAL BRIDGE — Ethernet 2 (192.168.1.5) went down — no Unreal can connect on it until it is back`
- warn (Windows, the chosen adapter is Public) `UNREAL BRIDGE — Ethernet 2 is on a Public network: Windows blocks StruKture there unless it is allowed on Public networks (Windows Security › Firewall & network protection › Allow an app through firewall › StruKture)`
- info (once per run on Windows, not loopback) `UNREAL BRIDGE — if Windows asks whether StruKture may use this network, allow it — tick Public too when the show network shows as Public (a switch with no internet often does)`
- info (once per run on the Mac, not loopback) `UNREAL BRIDGE — if macOS asks to accept incoming connections or to find devices on the local network, allow StruKture`
- info `UNREAL BRIDGE off — 1 Unreal was told and let go` / `UNREAL BRIDGE off`
- info `UNREAL BRIDGE — moved to port 47931 — Unreal was told; type the new port in StruKture Link`

Token:
- info `UNREAL BRIDGE — made this computer's bridge token (Settings › UNREAL BRIDGE shows it)`
- warn `UNREAL BRIDGE — the saved token could not be read — made a new one; pair Unreal again`
- warn `UNREAL BRIDGE — could not save the token (<path>: <why>) — it lasts until StruKture closes`
- warn `UNREAL BRIDGE — new token: every Unreal must pair again with it (2 were closed)`
- warn `UNREAL BRIDGE — the token was set by hand: every Unreal must pair again with it (2 were closed)`
- warn `UNREAL BRIDGE — StruKture stopped unexpectedly last time while TEST LIVE was on — Unreal holds its last pose; TEST LIVE AGAIN in UNREAL BRIDGE resumes`

Pairing and refusals:
- info `UNREAL BRIDGE — 192.168.1.20 paired and drives the panel: "STAGE-PC" · Demo Show · /Game/Maps/Main · Unreal 5.8.3 · StruKture Link 1.2.0` (` — a TEST CLIENT` appended for a fake; `Unreal <engine>` only when `engine` starts with a digit, and `<app> <plugin>` only when `plugin` does — otherwise `plugin` alone, or `app` when it is empty)
- info `UNREAL BRIDGE — 192.168.1.21 paired read-only: "NODE-2" · Demo Show · Unreal 5.8.3 — "STAGE-PC" drives the panel`
- warn `UNREAL BRIDGE — refused 192.168.1.20: wrong bridge token. Copy the token from Settings › UNREAL BRIDGE into StruKture Link.`
- warn `UNREAL BRIDGE — 192.168.1.20 is still being refused: wrong bridge token (14 more tries)` (at most once a minute per address and code; a new event per (address, code) only after it pairs or 10 minutes pass)
- warn `UNREAL BRIDGE — 192.168.1.20 sent 5 wrong tokens in a minute — ignored for 60 s (copying or making the token in Settings lifts it)`
- warn `UNREAL BRIDGE — 192.168.1.20 connected but did not finish pairing in 4 s — closed`
- warn `UNREAL BRIDGE — refused 10.8.0.4: it is not on Ethernet 2's network (192.168.1.0/24). Tick Allow routed computers in Settings › UNREAL BRIDGE if it reaches StruKture through a router or VPN.`
- warn `UNREAL BRIDGE — "GUEST-PC" (10.8.0.4) is not on Ethernet 2's network (192.168.1.0/24) and Allow routed computers is off now — closed` (one still pairing is named by its address alone)
- warn `UNREAL BRIDGE — refused 192.168.1.22: 8 Unreal computers are watching already` (` — it asked to drive the panel, and the one driving it has no room to watch` appended for a takeover)
- warn `UNREAL BRIDGE — refused 192.168.1.20: its first line was over 64 KB`
- warn `UNREAL BRIDGE — refused 192.168.1.20: it did not send JSON StruKture can read`
- warn `UNREAL BRIDGE — refused 192.168.1.20: its StruKture Link speaks bridge protocol 2, this StruKture speaks 1 — update StruKture or the plugin`
- warn (at most once per 10 s) `UNREAL BRIDGE — too many unpaired connections from the network — the oldest were closed`
- info `UNREAL BRIDGE — "STAGE-PC" (192.168.1.20) reconnected — the old connection was closed`
- info `UNREAL BRIDGE — "STAGE-PC" took over from "FOH-PC" (now watching)` (at pairing, or by a heartbeat's `takeOver`)
- info `UNREAL BRIDGE — "STAGE-PC" drives the panel now (it asked to take over)` (a heartbeat's `takeOver` with no primary)
- info `UNREAL BRIDGE — "NODE-2" drives the panel now ("STAGE-PC" left)`
- info `UNREAL BRIDGE — "STAGE-PC" left; no Unreal drives the panel now (a TEST CLIENT is never promoted)`

Connection state:
- info `UNREAL BRIDGE — "STAGE-PC" is on level /Game/Maps/Show2 now`
- info `UNREAL BRIDGE — "STAGE-PC" follows the playhead` / `UNREAL BRIDGE — "STAGE-PC" stopped following`
- info `UNREAL BRIDGE — "STAGE-PC" left (it said: closing the editor)`
- warn `UNREAL BRIDGE — lost "STAGE-PC": the connection dropped`
- warn `UNREAL BRIDGE — lost "STAGE-PC": nothing heard for 20 s — closed`
- warn `UNREAL BRIDGE — "STAGE-PC" stopped reading for 10 s (2.3 MB waiting) — closed`
- warn `UNREAL BRIDGE — "STAGE-PC" sent a line over 4 MB — closed`
- warn `UNREAL BRIDGE — "STAGE-PC" sent 5 lines that are not JSON StruKture can read — closed`
- warn `UNREAL BRIDGE — "STAGE-PC" is connected but has not drawn the lanes for 4 s (the editor is busy: a level load, a shader compile or a dialog)` / info `UNREAL BRIDGE — "STAGE-PC" draws the lanes again` (only while TEST LIVE is on and the primary's hello says `live:true` and `following:true`; a warning given is dropped without the second line when that state ends)
- warn `UNREAL BRIDGE — StruKture's interface stopped answering for 2.5 s while playing — Unreal holds at 63.2 s` / info `UNREAL BRIDGE — StruKture's interface answers again — Unreal follows the playhead`

The page's own lines about the same connection (under `unreal`, not in the host's ring):
- warn `TEST LIVE — "STAGE-PC" follows but applies none of the lanes: <why>` (once a stretch) / info `TEST LIVE — "STAGE-PC" applies the lanes again` — while TEST LIVE is on, a primary whose hello says `following:true` and `live:false` once the shortest of its `appliedAgoMs`, the time since it paired and the time since TEST LIVE went on is over 3000 ms. `<why>` is StruKture's own reading: `no song is open in StruKture` (`transport.song` empty), `the lanes of the song that plays are not with it (over 4 MB as JSON, or still on their way)` (the bridge's keys body is of another song), else `StruKture Link holds its pose — look at it in Unreal`. A test client is named `"STAGE-PC (TEST CLIENT — moves nothing)"`.
- info `UNREAL BRIDGE — Unreal holds its last pose (“Demo Song A” at 63.2 s) while “Intro” loads` (once per song switch, while the bridge runs) / warn `UNREAL BRIDGE — “Intro” did not load, so Unreal follows StruKture again: the lanes of “Demo Song A”` (a switch its own activation ends without the engine taking the song — a failed analysis; not one the operator replaced by picking another song while it loaded, which ends the hold with no line)

Lanes and moods:
- warn (once per version) `UNREAL BRIDGE — the lanes are 21.4 MB, over the 16 MB the bridge sends — Unreal keeps the last ones`
- warn (once, until moods fit again) `UNREAL BRIDGE — the moods are 1.2 MB as JSON, over the 1 MB the bridge sends in one line — Unreal keeps the last moods it had: fewer moods, or fewer mod rows`

Requests:
- warn `UNREAL BRIDGE — "STAGE-PC" did not answer RE-READ in 20 s`
- warn `UNREAL BRIDGE — BAKE StruKture_Demo_Song_A: nothing from "STAGE-PC" for 30 s — given up; check the asset in Unreal`
- warn `UNREAL BRIDGE — "STAGE-PC" left during BAKE StruKture_Demo_Song_A — its outcome is unknown; check the asset in Unreal`
- warn `UNREAL BRIDGE — "STAGE-PC" did not answer OPEN IN UNREAL in 5 s` / warn `UNREAL BRIDGE — "STAGE-PC" did not answer the BAKE cancel in 5 s` (each deadline runs from when the request's line went out)
- info `UNREAL BRIDGE — "STAGE-PC" answered the BAKE cancel after the 5 s deadline — BAKE StruKture_Demo_Song_A is cancelled` / info `UNREAL BRIDGE — "STAGE-PC" answered OPEN IN UNREAL after the 5 s deadline` (a late ok `ack`; a late `ok:false` ends `: <its error>`)

Audio:
- info `UNREAL BRIDGE — sending Demo Song A.mp3 (9.4 MB) to "STAGE-PC"`
- info `UNREAL BRIDGE — "STAGE-PC" has Demo Song A.mp3 (9.4 MB in 1.3 s, sha256 3f9c1a2b…)`
- warn `UNREAL BRIDGE — "STAGE-PC" asked for the audio of a song StruKture has not offered — refused`
- warn `UNREAL BRIDGE — Demo Song A.mp3 on this computer is not the file the song was made from (its sha256 differs) — not sent. Relink the song's audio.`
- warn `UNREAL BRIDGE — Demo Song A.mp3 is missing on this computer (<path>) — not sent`
- info `UNREAL BRIDGE — "STAGE-PC" asked for Demo Song A.mp3 while the show runs (Art-Net timecode out is sending) — not sent; it can ask again once that stops` (the causes of section 13)
- warn `UNREAL BRIDGE — stopped sending Demo Song A.mp3 to "STAGE-PC" at 4.1 of 9.4 MB: the show started (the transport plays)`
- info `UNREAL BRIDGE — "STAGE-PC" stopped the audio transfer at 4.1 of 9.4 MB`

Beacon (once per change of state):
- info (first 10 s on the Mac) `UNREAL BRIDGE — the beacon waits for macOS Local Network permission — allow StruKture if macOS asks`
- warn `UNREAL BRIDGE — the beacon could not be sent on 192.168.1.255 — StruKture Link can still connect by typing 192.168.1.5:47930`
- warn (Mac, after 10 s) `UNREAL BRIDGE — the beacon could not be sent on 192.168.1.255 — macOS may be blocking it: allow StruKture in System Settings › Privacy & Security › Local Network, or type 192.168.1.5:47930 in StruKture Link`
- info `UNREAL BRIDGE — the beacon is reaching 192.168.1.255 again`

Operator and MCP actions (TEST LIVE, CREATE LANES, BAKE asked / reports / refusals, RE-READ, OPEN IN UNREAL, token COPY / SHOW /
SET, Settings refusals) are the page's own lines, never in this ring.

## Appendix A — the golden session (pair-and-bake)

The `pair-and-bake` scenario of `scripts/tests/unreal_bridge_session.jsonl`, in order: `C>S` is a line the client sends, `S>C` a line StruKture sends, `#` what happens in StruKture between them. In `S>C` lines the strings `"<num>"`, `"<hex8>"`, `"<hex16>"`, `"<hex64>"`, `"<b64>"` and `"<any>"` stand for any value of that shape; every other value is exact (StruKture's nonce is fixed for the test), and StruKture may add keys. Ticks (`transport` with `reason:"tick"`) arrive between the other lines as well; the two shown are the first two after the time replies. The test cuts lane parts at 698 bytes of body text so that a small body comes in parts; StruKture's own parts are up to 48 KiB. A plugin test can replay the `C>S` lines against StruKture with this token and compare. The `bindings` row's `value` is the value applied (section 11): at 10 s the lane is past its last key, 0.5, the Chaos mood leaves 0.5 as it is, and over 0..300 that is 150. The `bindings` with `rev` 1 goes out before the heartbeat that names `bindingsRev` 1. The bake sends a `bakeProgress` at each stage (section 12): its baked lanes in (held already), then its lanes bound.

```text
# scenario pair-and-bake: token TEST-2345-6789-ABCD-EFGH, StruKture's nonce 9f1c2a7e5b3d4c60
# StruKture: the playhead is paused at 10 s on Golden Song
# StruKture: the operator switches TEST LIVE on
# StruKture: the mood stack: Chaos at 0.3 (moods version m9c0d1e2f)
# StruKture: the keys body k0a1b2c3d is ready
C>S {"v":1,"type":"hello","clientId":"fake-test","tokenId":"260fd394","clientNonce":"0a1b2c3d4e5f6071","app":"StruKture Link","plugin":"golden","engine":"5.8.3","host":"GOLDEN-UE","os":"Windows 11","project":"Golden","level":"/Game/Maps/Main","levelVersion":"1","mode":"editor","role":"primary","takeOver":false,"fake":false}
S>C {"v":1,"type":"error","code":"auth-challenge","nonce":"9f1c2a7e5b3d4c60","fatal":false}
C>S {"v":1,"type":"hello","clientId":"fake-test","tokenId":"260fd394","clientNonce":"0a1b2c3d4e5f6071","app":"StruKture Link","plugin":"golden","engine":"5.8.3","host":"GOLDEN-UE","os":"Windows 11","project":"Golden","level":"/Game/Maps/Main","levelVersion":"1","mode":"editor","role":"primary","takeOver":false,"fake":false,"proof":"4675d55776b2ecf1b25443c511e71ef51a347834b42fac9325332d2e9266036a","t0":5123.456789}
S>C {"v":1,"type":"welcome","protocol":1,"app":"StruKture","version":"<any>","build":"<any>","host":"<any>","project":"<any>","session":"<hex8>","connection":"<num>","role":"primary","readOnly":false,"primary":null,"live":true,"liveCause":"operator","transportHz":20,"maxLineBytes":4194304,"features":["transport","lanes","moods","time","inspect","bake","audio","openAsset","watchers"],"serverProof":"f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5","t0":5123.456789,"rxMono":"<num>","rxWall":"<num>","txMono":"<num>","txWall":"<num>"}
S>C {"v":1,"type":"transport","seq":"<num>","monoSec":"<num>","wallSec":"<num>","positionSec":10,"playing":false,"rate":1,"live":true,"liveCause":"operator","stale":false,"durationSec":200,"loop":null,"song":{"id":"song_golden","name":"Golden Song"},"lanesVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","reason":"connect"}
S>C {"v":1,"type":"moods","version":"m9c0d1e2f","keysVersion":"k0a1b2c3d","song":"song_golden","moods":[{"id":"moodgold1","name":"Chaos","color":"#ff8a3d","weight":0.3,"up":true,"mods":{"name:cube › location z [0..300]":{"gain":1.6,"offset":-0.3,"invert":false}}}]}
S>C {"v":1,"type":"lanesBegin","version":"k0a1b2c3d","kind":"keys","keysVersion":"k0a1b2c3d","moodsVersion":null,"song":"song_golden","bytes":1177,"parts":2}
S>C {"v":1,"type":"lanesPart","version":"k0a1b2c3d","i":0,"data":"{\"schema\":\"strukture.lanes.1\",\"kind\":\"keys\",\"version\":\"k0a1b2c3d\",\"keysVersion\":\"k0a1b2c3d\",\"moodsVersion\":null,\"evaluator\":\"strukture.eval.3\",\"project\":{\"name\":\"Golden\",\"fps\":\"30\",\"fpsRational\":[30,1],\"df\":false},\"song\":{\"id\":\"song_golden\",\"name\":\"Golden Song\",\"analysed\":true,\"durationSec\":200,\"beatDur\":0.5,\"bpmExact\":120,\"beatDurAt0\":0.5,\"detectedBeatDur\":0.5001,\"tempoMap\":null,\"channel\":\"stereo\",\"tcOffset\":\"01:00:00:00\",\"tcOffsetSec\":3600,\"audioPath\":\"D:\\\\Shows\\\\Golden\\\\Golden Song\\\\source\\\\golden.wav\",\"audio\":{\"file\":\"golden.wav\",\"sha256\":\"3a004e2506974ed917f2ceb3b022e00469e4c7cca116fc038c2515eaeb81dd71\",\"size\":65536,\"missing\":false}},\"lanes\":[{\"id\":\"kt1\",\"index\":0,\"storedName\":\"Cube "}
S>C {"v":1,"type":"lanesPart","version":"k0a1b2c3d","i":1,"data":"› Location Z [0..300]\",\"name\":\"Cube › Location Z [0..300]\",\"addr\":\"\",\"color\":\"#7dd8ff\",\"smooth\":true,\"moodKey\":\"name:cube › location z [0..300]\",\"nameLink\":{\"node\":\"Cube\",\"group\":null,\"property\":\"Location Z\",\"range\":[0,300]},\"sorted\":true,\"skipped\":0,\"keys\":[[0,0.2,\"smooth\"],[4,0.8,\"bend:0.12349999\"],[8,0.5,\"ease:1.5,0\"],[12,0.5,\"linear\"]],\"constant\":0,\"group\":null,\"keysMoodBaked\":null,\"constantMoodBaked\":null,\"moodsExact\":null,\"moodsUp\":null}],\"groups\":[],\"moods\":null}"}
S>C {"v":1,"type":"lanesEnd","version":"k0a1b2c3d"}
C>S {"v":1,"type":"time","id":1,"t0":5123.5}
S>C {"v":1,"type":"time","id":1,"t0":5123.5,"rxMono":"<num>","rxWall":"<num>","txMono":"<num>","txWall":"<num>"}
C>S {"v":1,"type":"time","id":"t2","t0":5123.6}
S>C {"v":1,"type":"time","id":"t2","t0":5123.6,"rxMono":"<num>","rxWall":"<num>","txMono":"<num>","txWall":"<num>"}
S>C {"v":1,"type":"transport","seq":"<num>","monoSec":"<num>","wallSec":"<num>","positionSec":10,"playing":false,"rate":1,"live":true,"liveCause":"operator","stale":false,"durationSec":200,"loop":null,"song":{"id":"song_golden","name":"Golden Song"},"lanesVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","reason":"tick"}
S>C {"v":1,"type":"transport","seq":"<num>","monoSec":"<num>","wallSec":"<num>","positionSec":10,"playing":false,"rate":1,"live":true,"liveCause":"operator","stale":false,"durationSec":200,"loop":null,"song":{"id":"song_golden","name":"Golden Song"},"lanesVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","reason":"tick"}
C>S {"v":1,"type":"bindings","rev":1,"song":"song_golden","lanesVersion":"k0a1b2c3d","rows":[{"laneId":"kt1","lane":"Cube › Location Z [0..300]","target":"Cube › StaticMeshComponent0 › RelativeLocation.Z","actor":"Cube","component":null,"property":"Location Z","lo":0,"hi":300,"rangeFrom":"name","integer":false,"groupId":null,"status":"ok","value":150,"note":""}]}
C>S {"v":1,"type":"hello","clientId":"fake-test","app":"StruKture Link","plugin":"golden","engine":"5.8.3","host":"GOLDEN-UE","os":"Windows 11","project":"Golden","level":"/Game/Maps/Main","levelVersion":"1","mode":"editor","role":"primary","takeOver":false,"fake":false,"live":true,"following":true,"playing":false,"song":"song_golden","lanesVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","applied":1,"missing":[],"problems":0,"feedErrMs":0.4,"appliedMonoSec":1000.5,"appliedPositionSec":10,"appliedAgoMs":16,"fps":59.9,"clock":{"offsetMs":-12.31,"rttMs":0.42,"samples":2},"bindingsRev":1}
# StruKture: the operator presses RE-READ
S>C {"v":1,"type":"inspectRequest","id":"u1","filter":"","maxProperties":2000}
C>S {"v":1,"type":"inspect","id":"u1","ok":true,"project":"Golden","level":"/Game/Maps/Main","levelVersion":"1","truncated":false,"propertiesListed":1,"propertiesMatching":1,"actors":[{"name":"Cube","label":"Cube","class":"StaticMeshActor","path":"/Game/Maps/Main.Main:PersistentLevel.Cube","mobility":"Movable","hidden":false,"components":[{"name":"StaticMeshComponent0","class":"StaticMeshComponent","root":true,"properties":[{"name":"Location Z","path":"RelativeLocation.Z","type":"float","value":60.0,"lo":null,"hi":null,"suggested":[-400,400],"integer":false,"keyable":true,"units":"cm","ambiguous":false,"note":""}]}]}]}
# StruKture: the baked body v5e6f7a8b is ready
S>C {"v":1,"type":"lanesBegin","version":"v5e6f7a8b","kind":"baked","keysVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","song":"song_golden","bytes":1448,"parts":3}
S>C {"v":1,"type":"lanesPart","version":"v5e6f7a8b","i":0,"data":"{\"schema\":\"strukture.lanes.1\",\"kind\":\"baked\",\"version\":\"v5e6f7a8b\",\"keysVersion\":\"k0a1b2c3d\",\"moodsVersion\":\"m9c0d1e2f\",\"evaluator\":\"strukture.eval.3\",\"project\":{\"name\":\"Golden\",\"fps\":\"30\",\"fpsRational\":[30,1],\"df\":false},\"song\":{\"id\":\"song_golden\",\"name\":\"Golden Song\",\"analysed\":true,\"durationSec\":200,\"beatDur\":0.5,\"bpmExact\":120,\"beatDurAt0\":0.5,\"detectedBeatDur\":0.5001,\"tempoMap\":null,\"channel\":\"stereo\",\"tcOffset\":\"01:00:00:00\",\"tcOffsetSec\":3600,\"audioPath\":\"D:\\\\Shows\\\\Golden\\\\Golden Song\\\\source\\\\golden.wav\",\"audio\":{\"file\":\"golden.wav\",\"sha256\":\"3a004e2506974ed917f2ceb3b022e00469e4c7cca116fc038c2515eaeb81dd71\",\"size\":65536,\"missing\":false}},\"lanes\":[{\"id\":\"kt1\",\"index\":0,\"storedName\""}
S>C {"v":1,"type":"lanesPart","version":"v5e6f7a8b","i":1,"data":":\"Cube › Location Z [0..300]\",\"name\":\"Cube › Location Z [0..300]\",\"addr\":\"\",\"color\":\"#7dd8ff\",\"smooth\":true,\"moodKey\":\"name:cube › location z [0..300]\",\"nameLink\":{\"node\":\"Cube\",\"group\":null,\"property\":\"Location Z\",\"range\":[0,300]},\"sorted\":true,\"skipped\":0,\"keys\":[[0,0.2,\"smooth\"],[4,0.8,\"bend:0.12349999\"],[8,0.5,\"ease:1.5,0\"],[12,0.5,\"linear\"]],\"constant\":0,\"group\":null,\"keysMoodBaked\":[[0,0.14600000000000002,\"smooth\"],[4,0.8540000000000001,\"bend:0.12349999\"],[8,0.5,\"ease:1.5,0\"],[12,0.5,\"linear\"]],\"constantMoodBaked\":0,\"moodsExact\":true,\"moodsUp\":1}],\"groups\":[],\"moods\":[{\"id\":\"moodgold1\",\"name\":\"Chaos\",\"color\":\"#ff8a3d\",\"weight\":0.3,\"up\":true,\"mods\":{\"name:cube › location z [0."}
S>C {"v":1,"type":"lanesPart","version":"v5e6f7a8b","i":2,"data":".300]\":{\"gain\":1.6,\"offset\":-0.3,\"invert\":false}}}]}"}
S>C {"v":1,"type":"lanesEnd","version":"v5e6f7a8b"}
# StruKture: the operator presses BAKE
S>C {"v":1,"type":"bakeRequest","id":"u2","song":{"id":"song_golden","name":"Golden Song"},"lanesVersion":"v5e6f7a8b","keysVersion":"k0a1b2c3d","moodsVersion":"m9c0d1e2f","assetName":"StruKture_Golden_Song","fps":30,"fpsRational":[30,1],"dropFrame":false,"startAt":"song","tcOffset":"01:00:00:00","tcOffsetSec":3600,"includeAudio":false,"audio":null,"replace":false,"expect":null,"tolerance":1e-06,"moods":"baked"}
C>S {"v":1,"type":"bakeProgress","id":"u2","progress":0.1,"stage":"baked lanes in"}
C>S {"v":1,"type":"bakeProgress","id":"u2","progress":0.5,"stage":"lanes bound — baking lane 1 of 1"}
C>S {"v":1,"type":"bakeReport","id":"u2","ok":true,"assetPath":"/Game/StruKture/StruKture_Golden_Song","revision":"1","lanesVersion":"v5e6f7a8b","fps":[30,1],"frames":6001,"startTimecode":"00:00:00:00","seconds":0.4,"moods":"baked","audio":{"included":false,"assetPath":null,"sha256":null},"worst":{"laneId":"kt1","maxError":4.5e-08,"atSec":27.03},"lanes":[{"laneId":"kt1","lane":"Cube › Location Z [0..300]","target":"Cube › RelativeLocation.Z","laneKeys":4,"unrealKeys":19,"maxError":4.5e-08,"atSec":27.03,"selfCheck":"ok"}],"skipped":[],"selfCheck":{"frames":6001,"maxError":4.5e-08,"atSec":27.03,"passed":true,"reference":"keysMoodBaked"},"notes":["Cube is Movable"]}
# StruKture: (StruKture's tests compare its status here)
C>S {"v":1,"type":"bye","reason":"closing the editor"}
C>S (closes the socket)
```

## Appendix B — changes

| Protocol | StruKture | Change |
|---|---|---|
| 1 | 0.41.0 | First version: pairing by HMAC-SHA256 challenge, roles (one primary, up to 8 watchers, test clients), clock sync, transport at 20 Hz, lanes in parts (keys, baked), moods, the heartbeat hello and bindings, inspect, bake, open asset, audio by SHA-256, the UDP beacon. StruKture's side ships for Windows; the Mac version of StruKture's bridge is on hold. |

## Appendix C — StruKture's own side

For reference only: how StruKture's interface drives its native bridge, and the golden files its tests replay. A plugin needs none of it.

### C.1 The golden files (StruKture's tests replay them)

- **`scripts/tests/unreal_bridge_session.jsonl`** — scripted wire sessions. Line format:
  `{"scenario":"<name>"}` starts a scenario; then `{"dir":"c2s"|"s2c","msg":{…}}` in order; `{"do":"<page action>","args":[…]}`
  lines are page calls the harness makes on the server at that point (`setTransport`, `setLanes`, `setMoods`, `offerAudio`,
  `request`, `setLive`, `stop`). In `s2c` messages the placeholder strings `"<num>"`, `"<hex8>"`, `"<hex16>"`, `"<hex64>"`,
  `"<b64>"`, `"<any>"` match any value of that shape; every other value must be equal; keys not listed must not be required.
  The server's nonce source is injected (`9f1c2a7e5b3d4c60`) so `serverProof` is exact.
  Scenarios: `pair-and-bake` (hello #1 → challenge → hello #2 → welcome → transport connect → moods → keys lanes in 2 parts →
  2 time pings → 2 ticks → bindings (rev 1, the value applied) → heartbeat hello naming rev 1 → inspectRequest / inspect →
  baked lanes → bakeRequest → a bakeProgress at each stage → bakeReport → client bye), `wrong-token` (a client holding a
  second real token, tokenId `fb9bee4c`: one auth error, then EOF), `wrong-proof` (the right tokenId, a proof over the two
  nonces swapped: challenge, one auth error, then EOF), `watcher` (second client watches and sends nothing primary-only,
  primary leaves → promoted), `audio` (ROUTING streams with the transport paused, the song offered (a WAV file Unreal
  imports, C.3), keys and baked lanes → bakeRequest with `includeAudio` → audioRequest, then bakeProgress baked lanes in (the
  order StruKture Link sends them: its audio requests skip ahead of its send queue) → that audioRequest refused `show-running`
  before any transfer → ROUTING stops → audioRequest again → begin, 2 chunks, end → bakeProgress audio in, lanes bound →
  bakeReport with the audio included; the client then holds that sha256), `lanes-request` (out of step first: the baked
  body is ready before the client pairs, so the bakeRequest names a body it does not hold → `lanesRequest {kind:"baked"}` → the body → a bakeProgress at each stage →
  bakeReport), `stop` (transport stopping, bye stopped). Every `c2s` line is one a client following this spec sends: a
  `bindings` value is the value applied, a heartbeat names only a `bindings` rev already sent on its connection, a bake sends
  a `bakeProgress` at each stage, and audio is asked for only by a bake with `includeAudio`, never for a sha256 the client
  holds (`test_unreal_bridge_fake.py` test 17 checks each of these).
- **`scripts/tests/unreal_bridge_status.json`** — one complete `status` object (C.2) with every key present. The C++ test
  checks `status()` after `pair-and-bake` has every key path of it with the same JSON type; the page tests use it as the mock
  return of `unrealBridgeStatus`.

### C.2 The page ↔ native contract

All functions are registered in `MainComponent.cpp` and declared in `WebBridge.h`; the page gates each with
`hasNativeFunction`. No WebView events (an event is lost while the view is hidden): the page polls.

| # | Function | Arguments | Returns |
|---|---|---|---|
| 1 | `unrealBridgeStart` | `[{port, interface, interfaceName, beacon, allowRouted, project, live}]` — `interface` `"all"`, `"127.0.0.1"` or an IPv4 of this computer | status (same port + interface while running → reconfigure only) |
| 2 | `unrealBridgeStop` | `[]` | status |
| 3 | `unrealBridgeStatus` | `[sinceEventSeq]` | status |
| 4 | `unrealBridgeSetLive` | `[on, cause]` — cause `operator` \| `startup` \| `bridge` | `true` |
| 5 | `unrealBridgeSetInfo` | `[{project}]` | `true` |
| 6 | `unrealBridgeTransport` | `[push]` (below) | `true` |
| 7 | `unrealBridgeSetLanes` | `[bodyJson, version, songId, kind]` — kind `keys` \| `baked` | `{ok, bytes, error?}` (`error` `too-big` \| `newline` \| `empty`) |
| 8 | `unrealBridgeSetMoods` | `[bodyJson, moodsVersion, songId, keysVersion]` — bodyJson is the moods array | `{ok, bytes, error?}` (`error` `too-big` when the whole moods line — head, array and newline — would pass 1 MiB; `newline`; `empty`) |
| 9 | `unrealBridgeOfferAudio` | `[[{song, path, sha256, size, name}]]` (max 8, replaces the list) | `true` |
| 10 | `unrealBridgeRequest` | `[type, body]` — `inspectRequest {filter, maxProperties}` \| `bakeRequest {…section 12 without id}` \| `bakeCancel {bake}` \| `openAsset {assetPath}` | `{ok:true, id}` \| `{ok:false, code, error}` (`no-unreal`, `busy`, `unknown-type`, `bad-body` — also `{ok:false, code:"bad-body", error:"the request is over 1 MB as one line"}` when the request line would pass 1 MiB) |
| 11 | `unrealBridgeTake` | `[kind, id]` — kind `inspect` \| `bindings` \| `bake`; id or `"latest"` | `{ok, kind, id, data}` (≤ 256 KiB) \| `{ok, kind, id, url, bytes}` (file route) \| `{ok:false, error}` |
| 12 | `unrealBridgeNewToken` | `[]` | status |
| 13 | `unrealBridgeSetToken` | `[text]` | status \| `{ok:false, error:"not a bridge token"}` |
| 14 | `unrealBridgeInterfaces` | `[]` | `[{name, address, prefix, broadcast, kind, gateway, linkLocal, suggested}]` (non-loopback) |
| 15 | `unrealBridgeClock` | `[pageMs]` | `{monoSec}` (StruKture's steady clock when the call arrived) |
| 16 | `unrealBridgeClearLockouts` | `[]` | `true` |

**The transport push** (`engine/unrealProtocol.ts` `UnrealTransportPush`):
`{positionSec, holdSec?, playing, rate, durationSec, loopEnabled, loopStartSec, loopEndSec, song:{id,name}|null, pageMonoSec?, pageWallMs, streaming, cause}`
— `positionSec` is the heard position while playing (engine position paused); `holdSec` (seconds, playing only, clamped to
0..1): `positionSec` is heard only `holdSec` after the reading — one output latency after a play, a seek or a loop wrap — and
the native anchor holds there until the reading time + `holdSec` (the page computes it with `clock.heardFollowAt`);
`pageMonoSec` the reading's time on StruKture's steady clock through the page's clock map (absent until mapped): with its lag
(arrival − `pageMonoSec`) inside −5 ms … +2.5 s a push is back-dated by the lag (by nothing when it is negative), so a push read
up to 2.5 s before it arrived is back-dated by all of it; outside that window the lag is 0 and `clockSkew` counts one;
`streaming` = `routingStreaming(playing)`; `cause` is ignored natively (kicks are detected natively; it reads `seek` for a
pause and a play in one call). Any change the page makes in one call is one push, with what the transport is once the call is
done: a seek, a loop wrap or a TEMPO step while playing stays `playing:true`; a playhead moved and played in one call
(Transport › Start, DECK SYNC or TC FOLLOW starting from pause, Lyrics ▶ PLAY) is one playing push at the target with
`holdSec`, which the native side kicks as `seek`; MCP stop is one paused push at 0 s. `holdSec` comes from the segments still
heard, so DECK SYNC rate changes inside one output latency hold nothing; a rate change or a TEMPO step ends its segment and
takes the position at one reading of the audio clock, so a render quantum landing between two readings is no seam to hold
for, and a TEMPO step (which restarts the source) holds at most the one render quantum it may really leave silent. During a
song switch the page pushes the previous song, paused where it had got to, until the engine holds the new song or the
activation ends without it.

**Status** (`scripts/tests/unreal_bridge_status.json` holds this with every key):
```json
{"running":true,"port":47930,"interface":"192.168.1.5","interfaceName":"Ethernet 2","interfaceKind":"ethernet","interfaceCategory":"public","allowRouted":false,
 "listening":["192.168.1.5:47930","127.0.0.1:47930"],"addresses":["192.168.1.5"],"host":"FOH-LAPTOP",
 "error":"","errorCode":"","session":"5f2c9a1e","token":"7K3Q-9XWM-2PDA-H4TN-ZB8R","tokenId":"260fd394","tokenFiles":["C:\\Users\\…\\StruKture\\unreal-bridge.json"],"tokenError":"",
 "lastExit":"clean","live":true,"liveCause":"operator","showRunning":false,"project":"Demo Show","pageStale":false,
 "beacon":{"on":true,"running":true,"port":47939,"periodSec":1,"sent":1234,"targets":["192.168.1.255","127.0.0.1"],"error":"","waitingForPermission":false},
 "lanes":{"keysVersion":"k1a2b3c4d","bakedVersion":"","moodsVersion":"m9c0d1e2f","song":"song_…","bytes":182345,"bakedBytes":0,"error":""},
 "transport":{"seq":4812,"playing":true,"positionSec":63.2,"rate":1.003,"song":"song_…","pushAgoSec":0.04,"lastLagMs":2.1,"clockMapped":true,"clockSkew":0,"stale":false},
 "primary":{"id":3,"clientId":"…","role":"primary","fake":false,"address":"192.168.1.20","via":"192.168.1.5","host":"STAGE-PC","app":"StruKture Link","plugin":"1.2.0","engine":"5.8.3","os":"Windows 11","project":"Demo Show","level":"/Game/Maps/Main","levelVersion":"7","mode":"editor","pairedAgoSec":120.3,"helloAgoSec":0.4,"connected":true,"live":true,"following":true,"playing":true,"song":"song_…","lanesVersion":"k1a2b3c4d","moodsVersion":"m9c0d1e2f","applied":5,"missing":["kt9"],"problems":0,"feedErrMs":0.4,"appliedErrMs":1.2,"appliedAgoMs":16,"fps":59.9,"clock":{"offsetMs":-12.31,"rttMs":0.42,"samples":34},"bindingsRev":3,"queuedBytes":0},
 "watchers":[],"pending":0,
 "lastRefused":{"address":"192.168.1.30","code":"auth","agoSec":12.0,"count":3},
 "requests":[{"id":"u7","type":"bakeRequest","state":"progress","code":"","error":"","progress":0.4,"stage":"baking lane 3 of 12","agoSec":3.1,"rev":2}],
 "revs":{"inspect":3,"bindings":17,"bake":2},
 "summaries":{"inspect":{"id":"u5","origin":"request","ok":true,"actors":42,"properties":630,"truncated":false,"bytes":183456,"agoSec":12.0},
              "bindings":{"rev":17,"rows":12,"ok":10,"noActor":1,"problem":1,"noKeys":0,"unbound":0,"lanesVersion":"k…","song":"song_…","agoSec":0.9},
              "bake":{"id":"u7","origin":"request","ok":true,"code":"","assetPath":"/Game/StruKture/StruKture_Demo_Song_A","worstError":4.5e-8,"notes":1,"lanesVersion":"v…","moods":"baked","audioIncluded":true,"agoSec":40.0}},
 "audio":{"offered":[{"song":"song_…","name":"Demo Song A.mp3","size":9876543}],"transfer":{"id":"a1","song":"song_…","sent":4194304,"size":9876543,"state":"sending"}},
 "events":[{"seq":41,"level":"info","text":"…"}],"eventSeq":41,"eventsDropped":0,
 "counters":{"accepted":3,"refused":1,"badLines":0,"transportSent":12000,"transportReplaced":0,"timeReplies":300,"timeDropped":0,"lanesParts":40,"bytesIn":456789,"bytesOut":12345678}}
```
- `interface`: `all`, `127.0.0.1` or the chosen address; `interfaceKind`: `ethernet`, `wifi`, `virtual`, `other`;
  `interfaceCategory`: Windows' network category of the chosen adapter (`public`, `private`, `domain`, `""` elsewhere).
- `errorCode`: `""`, `port-in-use`, `port-reserved`, `interface-missing`, `listen-failed`, `no-interface`. While the switch is on,
  the page tries a start that failed with `interface-missing`, `port-in-use` or `listen-failed` again every 5 s until it listens
  (MCP `unreal_status` says `bridge.retrying: true` meanwhile); ↻ REFRESH NETWORKS in Settings › UNREAL BRIDGE tries at once
  (choosing the network the Network row already shows does nothing).
- `lastExit`: `first` (no earlier file), `clean`, `unclean` (the last run never stopped the bridge), `unclean-live` (…with TEST
  LIVE on) — the page then offers TEST LIVE AGAIN.
- `requests[].state`: `sent`, `progress`, `done`, `failed`; `code` on failure: `timeout`, `disconnected`, `no-unreal`,
  `cancelled`, `stopped`. A bake is `done` once any `bakeReport` arrived (its own `ok`/`code` inside).
- `events`: at most 200 with `seq > sinceEventSeq` from a ring of 1000; `eventsDropped` counts entries that fell out unread.
- `token` is the formatted token for the page; **MCP output must drop it** (`unreal_status` shows `tokenHint` only).
- Host text is sanitised (control characters stripped, 64 characters at most) and is for the panel only.

### C.3 Notes on StruKture 0.41.0

- The status object's `summaries.inspect`, `summaries.bindings` and `summaries.bake` also carry `fake` (a TEST CLIENT sent it), and `unrealBridgeTake` answers carry `origin` and `fake`, so SHOW CHECK and BAKE's stamp can leave a test client out.
- The golden session file also uses a `note` (the replay rules on the first scenario line; on others what that scenario's client holds) and `limits` / `audioFile` on scenario lines, `client` and `close` on `c2s` lines, `{"dir":"s2c","eof":true}` for the server closing, and a `status` page action.
- `audioFile` is the file a harness writes in place of its `placeholder` path: `size` bytes, byte i = i % 251, then its `header` (hex) written over the first bytes. In the `audio` scenario that is a 44-byte RIFF/WAVE header (16-bit PCM, stereo, 44100 Hz, the other 65 492 bytes its data), so the file is a WAV Unreal's importer reads and the bake reports it included. Its SHA-256 is the scenario's `sha256` (`3a004e2506974ed917f2ceb3b022e00469e4c7cca116fc038c2515eaeb81dd71`), which every line naming the song's audio carries — the lanes bodies' `song.audio` too.
- A `too-big` refusal before pairing is a pairing line (hello #1 or #2) over 64 KiB.
- Moods messages are capped at 10 a second natively; a fader ride sends no extra transports (`transport.moodsVersion` follows on the next tick). A new moods line goes to every client when the version, the keys version or the song of `unrealBridgeSetMoods` changes.
- The Mac version of StruKture's bridge is on hold: on a Mac `status.beacon.waitingForPermission` is always false and adapters report the kind `other`.
