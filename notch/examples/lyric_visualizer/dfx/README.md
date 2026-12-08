# StruKture → Notch: per-song "Lyric Visualizer.dfx"

> Copied into StruKture on 2026-10-28 from the kit the Notch project made (0.48.0). StruKture's builder is
> `frontend/src/engine/lyricsDfx.ts`: its project text matched `build_lyric_dfx.py`'s byte for byte on both test songs,
> apart from Extrude, which StruKture sets to 0. The kit's `out/` builds, `work/` stages and `tests/` renders stayed
> with the Notch project and are not here.
>
> 0.48.1: StruKture also makes the LYRIC TEXT Region a row taller (`rect` 2043 871 2459 1345) and names LYRIC LIVE in its
> notes. A node block can't be added, so the scene script makes LYRIC LIVE when the project opens, under LYRIC NEXT at
> 2143,1211, inside that box. Checked in NotchRenderNodeCLI on song 2: empty at 21.0 s, the line at 21.6 s (its first
> word starts at 21.51 s).

The Notch twin of `Lyric Visualizer.toe`: one Notch project per song, with these four things:
- the composition named after the song and exactly the song's length;
- the song's audio embedded on a Sound Loader under the root, with its waveform on the timeline;
- the lyric scene laid out in three titled Regions: STRUKTURE, LYRIC SCENE, LYRIC TEXT;
- StruKture Lyrics Scene.js playing the words CSV from frame 1.

| Path | What |
|---|---|
| `template/Demolition.script` | **a)** the template project XML, saved by Notch Builder 1.0.2.30, pure ASCII |
| `SPEC.md` | **b)** every per-song substitution, encoding and zip entry, the answers to the open questions, and what StruKture must also do |
| `build_lyric_dfx.py` | **c)** the reference builder (Python 3.12, standard library only) |
| `out/<song>/Lyric Visualizer.dfx` | the two test songs, built by c) and checked |
| `make_template.py`, `work/` | how the template was made from Builder saves (SPEC.md section 7) |
| `tools/` | the checks: `open_in_builder.ps1` (opens a .dfx in a fresh Builder and prints its load log), `check_probe.py` (compares a probe build's text changes with the CSV), `audio_peak.ps1` (Windows' audio peak meter for a process) |
| `tests/` | logs and renders of the checks below; the test .dfx files themselves were deleted (rebuild them with the switches in `build_lyric_dfx.py`) |

```
python -I build_lyric_dfx.py "C:\Users\you\Documents\StruKture\Songs\<song>"            # -> <song>\Lyric Visualizer\Lyric Visualizer.dfx, if none is there
python -I build_lyric_dfx.py "<song dir>" --out <file.dfx> [--probe]                          # anywhere; --probe adds a Text String logger
```

## What was checked, and how (2026-10-28, Notch 2026.2 / 1.0.2.30)

| Check | Song 1 "Low Tide 26 6.1" (stereo .aif) | Song 2 "ANCHOR_TC_06300000" (LTC song, mono cache WAV) | How |
|---|---|---|---|
| Opens with every node created | yes, no `unable to create effect` | yes | Builder load log (`tools/open_in_builder.ps1`), CLI logs |
| 1. Composition named after the song | "Low Tide 26 6.1" | "ANCHOR_TC_06300000" | Builder composition list (screenshot), probe `layer=` |
| 2. Audio embedded and playing | `.aif` + `.fft` members, 44.1 kHz 2 ch 04:22:04 in Resources; peak meter 0.27–1.00 while playing | WAV member, 44.1 kHz 1 ch 03:08:07 | Resources panel, `tools/audio_peak.ps1` (song 1) |
| 2. Waveform on the timeline | yes | yes | Builder screenshot |
| 3. Composition = song length | 1572923 ticks (262.154 s) | 1129411 ticks (188.235 s) | probe: Layer and every timed node span exactly `0..TICKS`, the Regions keep 3000 |
| 4. Scene and Regions | 6 scene nodes, STRUKTURE / LYRIC SCENE / LYRIC TEXT | same | Builder nodegraph and minimap (three boxes), XML rects |
| 5. Scene.js runs, Current Camera Lyrics Camera | "the scene is already here - writing the lyrics into it", viewport on Lyrics Camera | same | Builder log and viewport |
| 5. Lyrics on time from frame 1 | every change of the three texts matched the CSV, 0.000–236.933 s | matched, 0.000–181.600 s | CLI pre-roll of the whole song at 30 fps with `--probe`, `tools/check_probe.py`; Builder playback checked by eye at 0–3 s (song 1) and 13.9 s (song 2) |
| 5. No warnings | none | the Scene script logs none; Notch logs two lines while it rebuilds the missing `.fft` (SPEC.md section 5) | logs |
| Renders headless | `tests/final_s1_80s/frame.png` | `tests/final_s2_14s/frame.png` | NotchRenderNodeCLI still |
| Moved off this machine | – | all three resources load from the members when no Filename exists on disk; lyrics still matched end to end | `--fake-root` test (t3) |

Encodings, the `.fft`, thumbnail and `numResources` questions, entity handling and the audio facts were each tested with their own build. Each is answered in SPEC.md, with the test it came from.

## Not checked

- **A/V sync was not measured.** The audio plays (peak meter) and is a Sound Loader under the root, which is Notch's timeline-locked audio, but I measured no offset between picture and sound.
- **The three Regions were never seen in one nodegraph view.** The panel was too short and fit-to-view did nothing. Only the minimap and the XML rects show all three at once.
- **The probe ran only in the CLI.** In Builder the text was checked by eye at a few times, not logged across the song.
- **Non-ASCII text in a Region's Notes in the 0xFE form was not tested;** only a Filename was. The builder therefore falls back to "the song's words CSV".
- **The CLI can't take a non-ASCII `-layername` from PowerShell** ("layer name specified is invalid"). The file is fine in Builder. StruKture doesn't run the CLI.
- **Only Notch 1.0.2.30 was tested,** with 44.1 kHz audio only. A 48 kHz song, and a song whose cache WAV is missing, were not tried.
