# DECK SYNC rig test — MIX and Ableton Link with Serato / Traktor

The checks to run on a real rig before DECK SYNC › MIX and Ableton Link go in front of a crowd. MIX
and Link have only been measured on made mixes (MIX TEST, `frontend/src/engine/mixTrack.test.ts`) and
two Link peers on one machine (`cpp/juce_app/tests/test_ableton_link.cpp`) so far.

## Setup

- The DJ's laptop with **Serato DJ Pro** or **Traktor Pro 4**, into the mixer as usual.
- The mixer's **booth** or **record** out into an audio interface on the StruKture machine. Note the
  inputs it arrives on.
- Both machines on the same network (wired or Wi-Fi) for Ableton Link — Link finds its peers by
  multicast on UDP 20808, so a guest Wi-Fi that isolates clients will not do.
- Every set-list song analysed. **MIX TEST** in DECK SYNC › MIX says "every song was found and none
  was mistaken for another" — if it does not, write down its lines first: the set list itself is the
  problem, not the rig.

## MIX (sound only — Link disabled)

DECK SYNC › MIX: CAPTURE = the interface, INPUTS = the pair the booth out is on, LISTEN TO THE MIX on.
DECK VIEWER open beside it.

| # | The DJ does | Expect | Write down |
|---|---|---|---|
| 1 | Plays one set-list song from its start, pitch 0, key lock off | MIX shows it within ~10 s; DECK VIEWER's playhead sits on the beat | seconds to find it; MATCH |
| 2 | Moves the pitch to +4 % then −6 %, key lock off, then on | MIX's % follows within a few seconds; the song stays found | does it slip a bar? |
| 3 | Blends into the next song over 16–32 bars, bass swapped on the EQ | MIX 2 appears during the blend; MIX moves to the new song as it takes over | when MIX switched vs. when the DJ would say the new song took over |
| 4 | Hard cut to another song | MIX moves within ~5–8 s | seconds the old song was held |
| 5 | Hot cue back to a drop / breakdown, then a 4-beat loop | MIX re-finds the place | seconds off its place |
| 6 | Stops the deck 10 s, plays on | MIX pauses where it stood and picks up | does it resume at the right place? |
| 7 | Plays a track NOT in the set list | MIX stays empty — no set-list song named | any wrong song, and its MATCH |
| 8 | Same as 1 with a vinyl / DVS deck (if there is one) | as 1 | |

With FOLLOW on (ON AIR or MIX), check the show: TIMECODE / ROUTING / LightAct follow the song the
mix plays. If the lights sit consistently early or late against the audio, set DECK SYNC's **TRIM**
(ms) and note the value — it is this rig's capture latency.

## Ableton Link

Serato: Setup › Ableton Link on, then Link in the top bar. Traktor: Preferences › Link, then LINK in
the header. StruKture: DECK SYNC › ABLETON LINK enabled.

| # | Do | Expect |
|---|---|---|
| 9 | FOLLOW; the DJ software in the session | "1 Link", the session tempo = the DJ's master tempo; the bar dots step on the beat |
| 10 | FOLLOW + MIX; the DJ rides the pitch on the master deck | the MIX deck's timing reads HEARD + LINK and its % moves at once, the position does not slip |
| 11 | FOLLOW; enabling StruKture's Link while the DJ plays | the DJ's tempo does not move (StruKture never writes in FOLLOW) |
| 12 | LEAD with Resolume or TouchDesigner (not the DJ software) in the session | their tempo = the song's BPM × StruKture's rate; their bar 1 = the song's downbeat |
| 13 | LEAD + START/STOP; play and pause StruKture | the other apps start and stop with it |
| 14 | LEAD; jump in the song (a cue) | the other apps' beat follows within a fraction of a second |

## After

Send back: the MIX TEST lines, the table above filled in, and StruKture's LOG (it lists every song MIX
locks on, moves to, holds or lets go, and every time Ableton Link is enabled, disabled or changes
mode). Those decide the defaults — how sure MIX must be before it names a song, how fast it switches —
before release.

## ADOPT CUES (Pro DJ Link players)

ADOPT CUES (0.40.0) reads a track's hot cues and memory points from the player's database. The
extended cue list's layout — above all where a hot cue's colour sits after its name — comes from the
public notes on the protocol and has not been checked against a real player yet, so the deck path's
hover help and LOG line say the colours may need checking. The rekordbox XML path is rekordbox's own
export and is trusted. Run this on a **CDJ-3000** and on an **NXS2** (and an older player if there is
one), with DECK SYNC on, TRACK DETAILS on, and DECK VIEWER and CUE SHEET open.

1. On each player, load a track from a rekordbox USB export that has **named, coloured hot cues A–H**,
   **two memory points** and a **memory loop**. LINK the deck to its set-list song in DECK SYNC if it
   is not matched.
2. The deck's head in DECK VIEWER reads **ADOPT n CUES** with the right n (8 + 3 = 11 for the track
   above). Write down n and how long after the title appeared the button did.
3. Click it. In CUE SHEET (load the song), compare every cue with the player's screen: its letter, its
   name (`A · Drop`; `HOT CUE B` when it has none; the memory points' names, else `MEMORY CUE` /
   `MEMORY LOOP`), its colour and its time (rekordbox's time + DECK SYNC › TRIM). Play the song with
   FOLLOW on: each cue fires where the DJ's cue is.
4. Check the colour on a hot cue **with** a name and one **without** — the colour byte sits after the
   name in the player's list, so a wrong offset shows on the named ones first. Write down any cue whose
   colour differs from the player's, with both colours.
5. In rekordbox, rename hot cue A and export again; load the track, ADOPT again: the LOG says
   `1 updated`, nothing added, and CUE SHEET shows the same cue with rekordbox's new name. Then give cue B a
   department in its card, move B by 2 s in rekordbox, export, ADOPT: B is **held** where it was, the
   LOG line is a warning, and CUE SHEET's note names it ("kept at … — rekordbox now has hot cue B at …").
6. On an older player (or one that answers only the original list): the LOG line says
   `its older cue list: hot cues A–C and memory points, no names or colours` (or `from the track's
   analysis file`), and only A–C and the memory points were added or changed — D–H from an earlier adopt
   are untouched, and no cue adopted earlier from the XML moved (its times round to half-frames, a few ms).
   Write down whether the memory points match the player's screen. Load a second track from that player:
   it is asked for its full cue list again (the DECK SYNC LOG never says it is no longer asked for a list the
   player answered).
7. Load a track on a deck that never answers cue requests (an unanalysed file, or a player that shares
   none): the deck's title, waveform and art appear at once, as before; the cues follow a few seconds
   later, or the button says the player sent no cue list (never "rekordbox has no hot cues"). Load a
   track on a second deck while the first one's cues are still being read: its title and waveform come at
   once. After three such tracks the LOG says once that the player is no longer asked for those lists;
   eject and reload a track to see them asked again.

Send back: the numbers of 2, every colour that differed in 4, and the LOG lines of 3, 5 and 6.
