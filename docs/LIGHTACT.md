# LightAct: one timeline per song, driven by StruKture

StruKture runs one master playhead: one active song at a time, the transport on it. In LightAct
that maps to **one timeline per song**, and one timecode feed serves all of them. There are three ways
to drive those timelines, and they do not mix on one timeline:

- **OSC play state** (§1–3): StruKture sends play / pause / stop to each song's timeline. LightAct's
  OSC control has no position input, so a seek in StruKture does not move LightAct.
- **Timecode chase** (§4): a Timeline Group follows the clock StruKture puts out (or the house LTC),
  each timeline's synced section starting at its song's timecode. Position and play state both come
  from the clock. **While a timeline chases, no OSC command may reach it**: a play, pause or cue
  arriving inside a synced section puts the timeline into *Ignoring TC* until the clock jumps
  (LightAct › Syncing to a timecode). Switch **TC CHASE** on the LightAct row in Settings ›
  TRANSPORT and StruKture sends that app nothing [0.17.17].

- **LightAct's own API** (§5): StruKture sends play, pause, stop **and seek** to the song's timeline, by
  the timeline's id. It needs LightAct 4.18 or newer on the same computer as StruKture. The LightAct row
  in Settings › TRANSPORT is set to **OSC** (the default) or **API**, never both: on API it sends no OSC.

The API also reads the running LightAct (its open project, its timelines and their sections), whichever
way the row is driven.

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
when play starts from the top [0.17.21], and nothing fires while TC CHASE is on [0.17.18]. A row set to
API (§5) fires the section with that cue number instead.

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
- pause goes only to the timeline that received `play`, stop only to one StruKture played or paused [0.17.16],
- a song that was paused gets `stop` on its timeline when another song or a filler plays [0.69.1]: LightAct goes on
  drawing a paused timeline, over the one that plays when it is higher in the list. Until then its picture stays. This
  needs a stop address of the song's own (`{song}`, or one typed for it),
- a timeline StruKture never played is not touched. LightAct opens a project with each timeline as its **On open** says
  (its properties: Stop, Play or Pause, Pause unless changed), so set it to **Stop**, or all of them are drawn from the
  start. CREATE TIMELINES makes them that way [0.72.2]; a row on the API stops them itself.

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

## 5. LightAct's API

LightAct 4.18 and newer answer questions about the running show on their own computer (JSON-RPC 2.0
on `127.0.0.1:9899`), and take commands there. StruKture uses it to match the set list to the timelines
LightAct has open right now, with the changes not saved yet, and, when the row is set to API, to play them.

**Switch it on in LightAct**: Edit › Preferences › **Enable REST & WebUI**, then restart LightAct. It is
off by default, and StruKture never switches it on. **The same switch starts LightAct's older web page
server on port 9899 on every network address of that computer, with no login**: anyone on the show
network can open it. Leave it off on a network you do not trust, or block port 9899 from outside in
Windows Firewall.

### What StruKture reads

Reading needs no setting in StruKture. While the LightAct row in Settings › TRANSPORT is on and its host
is this computer (`127.0.0.1`, `localhost` or one of its own addresses), the line under the row says:

- **connected**, the project LightAct has open, and how many songs have a timeline in it;
- or **not connected**, and why. **TRY NOW** connects at once; by itself it tries again after 1 s, then
  with a growing delay up to 15 s (15 s at once when this LightAct refused or is too old);
- or that the row's host is another computer. The API answers only on LightAct's own computer, so
  StruKture has to run there to use it. OSC works from any computer.

**Which timeline is a song's**, in this order:

1. the one you picked under **▾ SONGS**. A pick is kept with the show, for that LightAct project only
   (timeline ids belong to one project), and stays when the timeline is renamed. A project LIGHTACT
   BRIDGE exported takes the picks of the file it was made from, for each timeline that still has the
   same number and name. A LightAct project never saved has no file to keep a pick for: save it first;
2. the one LIGHTACT BRIDGE writes the song to in that project, once the bridge has read that file, unless
   only part of its name fits (the bridge takes such a one by itself);
3. the only timeline of the song's name. Case, spaces, accents and the `_TC_HHMMSSFF` tail do not count;
4. the only timeline named like the song's first 31 characters, which is all LightAct keeps of a name (measured
   on 4.18.0 with names in plain letters) [0.69.1], unless another song or filler of the set list begins the same:
   those wait for **CONFIRM**.

A timeline whose name holds only part of the song's (*Glass Harbor* and *Glass Harbor Intro*) is never
taken by itself: **CONFIRM** it, or pick another. Two timelines of the song's name are not guessed
either. On a row set to API the FILLER slots are in the list too. SHOW CHECK › OUTPUTS names the songs with
no sure timeline: as information on OSC, as a warning on API, where such a song plays nothing in LightAct. On
API it also names the songs with a cue trigger that fires no section.

StruKture reads the project again every second and the sections about every five, so another project
opened or a timeline renamed shows by itself. While LightAct opens a project it may not answer, or answer
with *no timelines in it yet*: the line says so, no song is named as missing, and after 30 s without an
answer StruKture connects again. LightAct just started has its own *startProject* open for a few seconds
before yours. The link reads with
five methods: `system.hello`, `system.describe`, `project.getInfo`, `timeline.list` and `section.list`.
With BACKUP on, each computer reads the LightAct on itself.

**LightAct's own time.** While the link is connected, StruKture shows where the active song's timeline stands
by LightAct's clock, and how far that is from StruKture's playhead: in the **LIGHTACT** tile of the TIMECODE
panel, counted like the SHOW CLOCK, and on the line under the LightAct row in Settings › TRANSPORT. It works
the same for a row on OSC, on API or on TC CHASE.

- *0.03 s behind* or *0.25 s ahead* is LightAct against StruKture, *in step* less than 0.005 s. *LightAct
  stands still* and *LightAct plays on* mean that only one of the two is playing.
- *…* means not known at this moment: just after a play, a jump or a cue, or while LightAct does not answer.
- **By itself it is only shown**: the two clocks run free after a play, and each correcting seek could be a visible
  jump. STRUKTURE SYNC LOCK (below) corrects by it. To lock LightAct to the frame, use timecode chase (§4).
- While one of the two is on screen StruKture asks `timeline.list` four times a second, and lets LightAct's
  time run on between two answers. For a filler only LightAct's time is shown.

### Driving LightAct over the API

Set the LightAct row to **API**. The row keeps its OSC addresses and per-song values for the day it is set back
to OSC; none of them goes out meanwhile. Its cue triggers fire over the API instead. API cannot be chosen
while the row's host is another computer.

| When | What the song's timeline gets |
|---|---|
| Play (transport ▶, FOLLOW engaging, play after a switch) | `timeline.seek` to StruKture's position, then `timeline.play` |
| Pause mid-song | `timeline.pause` |
| Stop (pause at the very start or end of the song) | `timeline.stop`, then `timeline.seek` to 0: LightAct's stop leaves the playhead where it is |
| The song changes while its timeline runs | the old song's timeline gets the stop, on its own id |
| A seek, a loop jumping back, a deck jump | `timeline.seek` |
| The playhead crosses a cue trigger | `section.trigger` for the section with that cue number: LightAct goes to its start and plays |
| A FILLER starts / ends | seek to 0 and play on the filler's timeline / stop on it. A filler with no timeline of its name plays nothing |

- **Pause and stop go only to the timeline that received play**, also when another one was picked for the
  song since. A play that could not go out gets no pause after it.
- **Only a sure timeline is played** (the three rules above). A song with none is said in the LOG.
- **No command is sent twice.** One that LightAct refused, or gave no answer to, is said in the LOG and
  dropped. While a seek waits for its answer only the newest position is kept.
- **A pause or stop that never went out**, because the connection was gone, leaves its timeline running. It
  gets its stop at your next play, pause or stop, before anything else, so two timelines do not run at once.
- **Other songs' timelines on Pause** [0.72.2]. LightAct draws a paused timeline, and opens a project with all of them on
  Pause unless their **On open** says otherwise. After every play of a song or filler StruKture asks once where the
  timelines stand (`timeline.list`), and each one of another set-list song or filler that is `paused` gets one
  `timeline.stop`. What LightAct said holds for 0.1 s, then it is asked again, so one that a cue or a hand has started
  meanwhile goes on. Your presses and cues go ahead of the next stop, also when LightAct is slow or stands still: they
  wait for the one question that is open, about 0.02 s. The playhead stays where it was. Left alone: a timeline that runs,
  one that is no song's for sure, and one paused in LightAct after that look, until the next play. The next play takes the
  place of what is left; another project, TC CHASE, OSC, a STANDBY and a lost connection end it.
- **Set to OSC, to TC CHASE or off**, the row takes back the commands still waiting for a busy LightAct.
- **A lost connection is not replaced by OSC.** The row says that nothing goes to LightAct, SHOW CHECK
  makes it a problem, and it is yours to switch to OSC. After a reconnect StruKture reads the project
  again and sends nothing by itself: LightAct joins at the next play or cue trigger, and a seek moves its playhead.
- **Another project opened in LightAct** drops the commands meant for the one before. The same project saved
  under another name goes on: its timelines have the same numbers and names. A project never saved cannot be
  driven: save it once.
- **TC CHASE** on: nothing is sent over the API either.
- **Delay**, measured on LightAct 4.18.0 at 60 fps with StruKture on the same computer: LightAct takes up
  a command at its next frame. Its timeline runs about 0.05 s after ▶ and then stays about 0.03 s (two
  frames) behind StruKture, the same at every play; over 20 seconds the distance did not change.
- **Speed.** The API has no speed control. LightAct plays at 1×, so at another TEMPO, or with a deck's
  PITCH, it drifts for as long as that lasts: at 110 % by 4 seconds in 40. Without STRUKTURE SYNC LOCK StruKture does
  not seek it back by itself, since every seek is a jump in the picture. It is in place again at the next play, seek or song
  change, or when DECK SYNC corrects StruKture's own position and the two are more than half a second apart.
  For a picture that must follow the pitch use timecode chase (§4).
- **Cue triggers** are the same ones as over OSC (§1), per song: a cue number and a song time. On an API row
  they are under **▾ SONGS › ▾ CUES**, where each says which section it fires, or why none. **section…** takes
  the cue number from a section of the open project. They fire by the same rules: once, as the playhead crosses
  the time while playing; a seek past one does not fire it.
  - **Which section**: the one whose cue number (Cue X, Y and Z in LightAct) is the trigger's, in the song's own
    timeline, else the only one in the project. Two of the same number are not guessed: nothing is fired, and
    the LOG and SHOW CHECK say so. LightAct does not list markers over the API, so a marker's cue number, and an
    address of your own, fire over OSC only.
  - A section in the song's own timeline moves that timeline to the section's start. It stays there, also when
    the section starts somewhere else than the song is, until the next play, seek or song change puts it back at
    StruKture's position.
  - A section in **another** timeline starts that timeline. StruKture does not pause or stop it with the song,
    as over OSC.
  - A cue that cannot go out (not connected, no section, or LightAct not answering for more than half a second)
    is said in the LOG and not fired later: by then it would jump back in the song.
- **BACKUP.** The API answers only on LightAct's own computer, so each StruKture can reach only the LightAct
  beside it. A STANDBY sends its LightAct no command. At a takeover nothing is sent by itself either: the
  LightAct beside the new LIVE computer stays where it stood until the next play, song change or cue trigger,
  and the other computer's LightAct plays on. A cue trigger the old LIVE computer fired is not fired again.
  For a backup LightAct that is in step at the takeover use timecode chase (§4) on both.
- **The five control methods** are `timeline.play`, `timeline.pause`, `timeline.stop`, `timeline.seek` and
  `section.trigger`. They change nothing in the project.
- **STRUKTURE SYNC LOCK** [0.72.0], a switch on a row that is on API (`syncLock` on the row; off by default):
  - **The start.** Its seek and play go out when the song is heard, 0.04 s ahead of it, which is how long LightAct takes
    to do them (a seek of a timeline that plays already: 0.012 s). After a longer silence the sound output can need up to a second to start (measured once: 0.96 s after
    2.5 minutes), and nobody can say how long: then they go out as the first sound comes out. A pause, a jump or another song before that
    sends nothing of the play that did not happen; a cue trigger at the very start comes after it. A FILLER and
    TEST go out at once.
  - **While it plays** `timeline.list` is asked four times a second, and LightAct's time, run on to now, is compared with
    the position that is heard. More than 0.1 s apart in two answers in a row, the same way, and it gets one
    `timeline.seek`. An answer that took long counts for as much less. After a seek the answers of the next 0.12 s are
    not looked at.
  - **A jump while it plays** goes out at once, aimed so that LightAct is with the sound when the new place is heard.
  - **At a TEMPO other than 100 %** the limit is 0.5 s.
  - **Three seeks that did not hold** (each off again within 3 s): it is left alone until the next play, jump or cue, or until TEMPO changes.
  - A timeline that somebody paused in LightAct is left alone (PAUSE and PLAY in StruKture start it again; a jump alone does not), one shorter than the song is over, and a cue that sent
    LightAct elsewhere in the song's timeline is held from there.
  - **For other programs** [0.72.1]: `get_transport` over MCP and the WEB REMOTE's state carry `lightact`: `phase` (`in`,
    `out`, `lost`, `still`, `ended`, `silent`, `starting`, `waiting`, `idle`, `off`, `chase`), `offSec` (seconds LightAct
    is ahead of what is heard, minus = behind, null = not known), `fixes` since the play or jump, the `timeline` and the
    row's `words`. It is null when no row is on API. The distance is there only while the lock is on and a song plays,
    and up to half a second old after a jump.
- **▾ TIMECODE** [0.72.0] on the row, for OSC and API alike. The API can neither read nor set a Start TC (`section.list`
  has none), so reading it is one `project.save` to a copy beside the show, which is read and deleted. **SET LIST →
  LIGHTACT** goes the way of SEND TO OPEN LIGHTACT, with TIMECODE & ORDER's writer and no new order; **LIGHTACT → SET
  LIST** sends nothing. Seconds are compared to the frame at the project's rate.
- **SEND TO OPEN LIGHTACT** [0.70.0], a button in the LIGHTACT BRIDGE panel, sends more, and so does SET LIST → LIGHTACT:
  `project.save` to a copy beside the show, then `timeline.create`, `layer.create`, `timeline.play` and, when
  LightAct did not open the project, `timeline.delete`. The API has no method that opens a project, so the layer
  holds LightAct's own Open Project File node. That node drops what is not saved, without a question. So right
  before it, one more `project.save` goes to a file that is deleted again: when it differs from the first copy in
  more than its time stamp, the project is not opened (a project that differs on every save is). None of it goes
  out on a STANDBY computer or while a timeline plays in LightAct, and nothing that failed is sent again. It works with the row on OSC, API or TC CHASE: it goes out on your click only, or on one `lightact_send` call with `send: true` over MCP [0.72.1].
  Details: [LIGHTACT_EXPORT.md](LIGHTACT_EXPORT.md).

## 6. Checks

- **LIGHTACT API · not connected.** *Not open, or its API is off*: see §5 for the switch, and restart
  LightAct after it. *Not with LightAct's API*: LightAct is older than 4.18, or another program has port
  9899. A row set to OSC works either way; one set to API sends nothing until it is connected.
- **A row set to API, and a song plays nothing in LightAct.** The LOG says why: no timeline of its name, two
  of it, or only part of it (▾ SONGS), or the project was never saved.
- **A row set to API, and a cue does nothing.** ▾ SONGS › ▾ CUES says which section the trigger fires, or why
  none. The section needs its cue number in LightAct (Cue X, Y and Z), and only one section may have it.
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
