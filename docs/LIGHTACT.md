# LightAct: one timeline per song, driven by StruKture

StruKture runs one master playhead: one active song at a time, the transport on it. In LightAct
that maps to **one timeline per song**, and one timecode feed serves all of them. There are two ways
to drive those timelines, and they do not mix on one timeline:

- **OSC play state** (§1–3): StruKture sends play / pause / stop to each song's timeline. LightAct's
  OSC control has no position input, so a seek in StruKture does not move LightAct.
- **Timecode chase** (§4): a Timeline Group follows the clock StruKture puts out (or the house LTC),
  each timeline's synced section starting at its song's timecode. Position and play state both come
  from the clock. **While a timeline chases, no OSC command may reach it**: a play, pause or cue
  arriving inside a synced section puts the timeline into *Ignoring TC* until the clock jumps
  (LightAct › Syncing to a timecode). Switch **TC CHASE** on the LightAct row in Settings ›
  TRANSPORT and StruKture sends that app nothing [0.17.17].

A third connection, **LightAct's own API** (§5), reads the running LightAct: its open project, its
timelines and their sections. It only reads. It drives nothing yet, and what goes out over OSC and
timecode is the same with it or without it.

## 1. What StruKture sends

Settings › TRANSPORT › LightAct (preset *LightAct · timeline play control*). Addresses are LightAct's
Control by OSC *Timeline control* set; every message carries an argument (int `1`), which LightAct
requires even for a trigger.

| When | Address | Argument |
|---|---|---|
| Play (transport ▶, FOLLOW engaging, play after a switch) | `/la/playctrl/timeline/<n>/play` | int 1 |
| Pause (transport ⏸ mid-song) | `/la/playctrl/timeline/<n>/pause` | int 1 |
| Stop (pause at the very start or end of the song; the song changes while its timeline runs) | `/la/playctrl/timeline/<n>/stop` | int 1 |

**Cue triggers.** LightAct's cues answer `/la/playctrl/cue/<CueX.CueY.CueZ>` (the three numbers are
properties of the cue in LightAct; the address must match its window exactly). In StruKture each
song's ▾ TIMELINE detail (§3) lists that song's cue triggers: a cue id and a song time, typed, taken
from the playhead (◉ NOW) or from the song's cue sheet. A trigger fires once, with int 1, as the
playhead crosses its time while playing; a seek past it does not fire it, a cue at 0:00.00 fires
when play starts from the top [0.17.21], and nothing fires while TC CHASE is on [0.17.18].

Seek and streamed time are not sent to LightAct (its OSC control has no position input; see §4).
Song name and BPM are not sent either (no LightAct address for them). The LOG's `transport` lines
show every packet (`→ 1 app · play`, `→ 1 app · stop (the previous song's own target)`).

`<n>` is the **timeline number from the Address column** of LightAct's Control by OSC window. It
can differ from the timeline's name and from its order in the project.

**PER-SONG** (the toggle on the LightAct row) replaces `<n>` per set-list song with **the song's name
as an address token** — lower case, letters / digits / `_` / `-` only, the `_TC_HHMMSSFF` suffix
dropped: *Bend and Break* → `/la/playctrl/timeline/bendandbreak/play`, *STRATA_TC_01150000* →
`/la/playctrl/timeline/strata/play` [0.17.20]. Name the timeline's addresses in LightAct's Control
by OSC window the same way and nothing needs typing per song; a value typed in the song's field (a
number, another name) wins over the token. The active song drives its own timeline. On a song change
(FOLLOW picking the next song from timecode, or a click in the set list / SET TRACKER):

- the song that was running gets `stop` on **its** timeline (not the new song's),
- if the transport keeps running, the new song's timeline gets `play`; if the transport paused
  (the usual case: FOLLOW re-engages a moment later), `play` follows when it plays again,
- pause / stop only ever go to the timeline that received `play` [0.17.16].

## 2. LightAct side

1. **Devices window → add an OSC Receiver.** Note its listening **port** (the default is 8010) and
   the machine's IP. Windows Firewall on the LightAct machine must allow inbound UDP on that port.
2. **Window → Control by OSC.** The *Timeline control* section lists the actions per timeline with
   their addresses; the number in the Address column is what StruKture needs per song. Addresses
   are editable in LightAct; if you rename them, put the same strings in StruKture (preset
   *Custom*, or edit the LightAct row's fields).
3. One timeline per song. Keep LightAct's own transport off those timelines so StruKture's play /
   pause / stop are the only thing driving them (a timeline that auto-plays on load fights the
   `stop` that StruKture sends when the previous song ends).

## 3. StruKture side

Settings › TRANSPORT › LightAct row:

1. **ON**. **Host** = the LightAct machine's IP, **Port** = the OSC Receiver's port.
2. **PER-SONG** on. A field appears per set-list song showing its name token as the placeholder; leave
   it empty to send `/la/playctrl/timeline/<token>/…`, or type the value LightAct's Address column
   shows for that timeline. **▾ TIMELINE** on a song opens the same two
   tables LightAct's Control by OSC window shows for that timeline: *Timeline control* with the
   address per action and what StruKture sends it on (play on ▶, pause on ⏸, stop at the song's end
   and on a switch; play & loop, play & pause and the jumps are listed but not sent), and *Cue
   triggers* with **+ CUE TRIGGER** [0.17.18]. Every address there is a text field, exactly like
   LightAct's window: it starts as the address built from the timeline number; type over it when
   you renamed the action in LightAct, clear it to stop sending that action, ↺ goes back to the
   built one. A cue id typed with a leading `/` is sent as that full address [0.17.19].
3. Press ▶ on a song: the LOG shows `transport · → 1 app · play` and the timeline runs. ⏸ pauses it,
   the end of the song stops it.

For a show that runs on house timecode: Settings › TIMECODE › **Auto-play songs from incoming
timecode** (or FOLLOW on the input engine). The incoming clock picks the song by its TC offset,
StruKture's transport chases it, and LightAct hears `stop` for the song that ended and `play` for
the song that starts, each on its own timeline.

## 4. Position: timecode chase

LightAct's OSC control covers play state and cue triggers; a scrub or seek in StruKture cannot be
pushed to a LightAct playhead over OSC. For LightAct to *follow the position*, use its timecode
chase: a **Timeline Group** with a timecode source (MTC, LTC or Art-Net timecode) and, in each
timeline, a **synced section** that starts at the song's timecode value.

The `_TC_HHMMSSFF` client files make this direct: the song whose name ends in `_TC_01150000` has
its TC offset `01:15:00:00`, so its LightAct timeline gets a synced section starting at
`01:15:00:00`. When the house clock reaches that value, StruKture plays that song (FOLLOW) and
LightAct's timeline is at the same place from the same clock.

Setup, with StruKture as the clock:

1. StruKture → LTC, MTC or Art-Net timecode → a LightAct **Timeline Group** (Source: that input).
2. Put each song's timeline in that group.
3. Set each timeline's synced section **Start TC** (Custom) to the song's offset, e.g. `01:15:00:00`.
4. Engage timecode sync on the group and on the timelines.
5. In StruKture, Settings › TRANSPORT › LightAct row: **TC CHASE** on. The row stays configured, but
   no transport message goes out to LightAct while it chases.

Ways to feed LightAct the clock (Settings › TIMECODE › TIMECODE OUT, from 0.38.0; any or all at
once, every one the transport position **plus the active song's TC offset** at the project frame
rate, lined up with the music as heard — a scrub in StruKture moves LightAct):

- **The house LTC itself.** LightAct's timecode source on its own audio input, the same feed
  StruKture chases (a split of the Audio4c line, or the generator's second output). Nothing to
  configure in StruKture.
- **LTC from StruKture.** LTC OUT on, LTC device = an output cabled to LightAct's audio input (or the
  music output's spare channel via LTC channel) — on one machine **Strukture TC Out**, a virtual cable
  LightAct reads as its audio input and nobody hears [0.38.1]: on a Mac StruKture installs its own
  (LTC OUT › INSTALL STRUKTURE TC OUT; LightAct's input = StruKture TC Out), on Windows VB-CABLE renamed
  "Strukture TC Out" / "Strukture TC In" (LightAct's input = Strukture TC In). LTC source AUTO plays a
  client file's own timecode side and generates LTC for every other song [0.38.0]; a Mac always
  generates (StruKture's own audio engine plays it). LightAct: Devices › Audio Input › Receive +
  Parse LTC; a group's Source = that input. Trim *Timecode lead* for LightAct's decode and render
  delay until its reading matches the SMPTE readout [0.17.25].
- **MTC.** MTC output = a MIDI port into the LightAct machine, or **StruKture MTC** on the same machine
  [0.38.1] — StruKture's own MIDI port on a Mac; on Windows the loopMIDI port of that name (make it
  before LightAct starts). StruKture sends quarter frames, one frame a cycle, plus a Full
  Frame on locate; LightAct reads the quarter frames: Devices › MIDI Receiver › Receive.
- **Art-Net timecode.** Art-Net timecode out on, Send to = 127.0.0.1 with LightAct's Project
  settings › DMX › NIC = localhost on one machine, or LightAct's IP with the NIC = the show network on
  two. LightAct only hears Art-Net on that NIC. Tools › DMX In › Art-Net › Enabled; the timecode
  shows under Timecode inputs and as "(Art-Net TC)" in a group's Source. One packet a frame.

**When the transport stops** HOLD (default) keeps sending the stopped frame so LightAct holds it and
follows a paused scrub; SILENT stops, and after the group's grace period (2 s) LightAct applies the
timeline's *On no TC*. 29.97 NDF / 23.976 go out over MTC and Art-Net as 29.97 DF / 24, which have
types; pick a rate both sides share.

Do not send OSC play / pause to a chasing timeline, not even by hand: LightAct's documented behaviour
is that a manual trigger inside a synced section makes the timeline ignore the timecode (*Ignoring
TC*) until the incoming TC jumps within a synced section. To pause LightAct during a rehearsal, pause
StruKture's transport: the clock stops and the chasing timelines stop with it.

## 5. LightAct's API: what StruKture reads

LightAct 4.18 and newer answer questions about the running show on their own computer (JSON-RPC 2.0
on `127.0.0.1:9899`). StruKture uses it to match the set list to the timelines LightAct has open right now, with
the changes not saved yet.

**Switch it on in LightAct**: Edit › Preferences › **Enable REST & WebUI**, then restart LightAct. It is
off by default, and StruKture never switches it on. **The same switch starts LightAct's older web page
server on port 9899 on every network address of that computer, with no login**: anyone on the show
network can open it. Leave it off on a network you do not trust, or block port 9899 from outside in
Windows Firewall.

**In StruKture** it needs no setting. While the LightAct row in Settings › TRANSPORT is on and its host
is this computer (`127.0.0.1`, `localhost` or one of its own addresses), the line under the row says:

- **connected**, the project LightAct has open, and how many songs have a timeline in it;
- or **not connected**, and why. **TRY NOW** connects at once; by itself it tries again after 1 s, then
  with a growing delay up to 15 s (15 s at once when this LightAct refused or is too old);
- or that the row's host is another computer. The API answers only on LightAct's own computer, so
  StruKture has to run there to use it. OSC does not.

**Which timeline is a song's**, in this order:

1. the one you picked under **▾ SONGS**. A pick is kept with the show, for that LightAct project only
   (timeline ids belong to one project), and stays when the timeline is renamed. A project LIGHTACT
   BRIDGE exported takes the picks of the file it was made from, for each timeline that still has the
   same number and name. A LightAct project never saved has no file to keep a pick for: save it first;
2. the one LIGHTACT BRIDGE writes the song to in that project, once the bridge has read that file, unless
   only part of its name fits (the bridge takes such a one by itself);
3. the only timeline of the song's name. Case, spaces, accents and the `_TC_HHMMSSFF` tail do not count.

A timeline whose name holds only part of the song's (*Glass Harbor* and *Glass Harbor Intro*) is never
taken by itself: **CONFIRM** it, or pick another. Two timelines of the song's name are not guessed
either. FILLER slots are not in the list. SHOW CHECK › OUTPUTS names the songs with no sure timeline, as
information: it does not change the verdict.

StruKture reads the project again every second and the sections about every five, so another project
opened or a timeline renamed shows by itself. While LightAct opens a project it may not answer, or answer
with *no timelines in it yet*: the line says so, no song is named as missing, and after 30 s without an
answer StruKture connects again. LightAct just started has its own *startProject* open for a few seconds
before yours. The link can send
only five methods, all of which read: `system.hello`, `system.describe`, `project.getInfo`,
`timeline.list` and `section.list`. With BACKUP on, each computer reads the LightAct on itself.

## 6. Checks

- **LIGHTACT API · not connected.** *Not open, or its API is off*: see §5 for the switch, and restart
  LightAct after it. *Not with LightAct's API*: LightAct is older than 4.18, or another program has port
  9899. OSC works either way.

- **Messages arrive but nothing plays.** The number in the address is not that timeline's Address
  column number, or the timeline is in a group whose play control is locked to timecode.
- **The previous timeline keeps running after a switch.** Update to 0.17.16 or later.
- **A timeline restarts from 0 on every play.** LightAct's `stop` resets a timeline; StruKture sends
  `stop` only at the song's start / end and on a switch, `pause` mid-song. If LightAct's action for
  the *pause* address is mapped to Stop, remap it.
- **A chasing timeline stops following the clock and shows Ignoring TC.** A play state command or a
  cue reached it while it chased. Switch TC CHASE on the LightAct row so StruKture sends nothing, then
  make the clock jump within a synced section (stop and restart the timecode, or seek in StruKture
  with Art-Net out): the timeline chases again.
- **Nothing arrives.** Confirm the host / port on the LightAct row, the receiver is enabled, and the
  firewall. StruKture's LOG shows the packets it sent; an OSC monitor on the LightAct machine
  (Protokol, or LightAct's own OSC log) shows what arrived.
