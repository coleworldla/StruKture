# Lyric Visualizer.dfx: what StruKture writes, per song

The Notch twin of `Lyric Visualizer.toe`. LYRICS › CSV WORDS writes `Songs/<song>/Lyric Visualizer/Lyric Visualizer.dfx`, but **only if that folder holds no `.dfx` yet** (any `.dfx` there is the user's).

Every rule below was measured in Notch Builder 2026.2 (1.0.2.30) and NotchRenderNodeCLI 1.0.2.30 on 2026-10-28, unless it is marked **not measured**. The reference implementation is `build_lyric_dfx.py`; it does exactly these steps, in this order, and checks that each one hit.

## 1. Inputs StruKture already has

| Value | Where it comes from |
|---|---|
| `TITLE` | `song.json` `title`. This is the composition's name. |
| `DURATION_S` | `song.json` `fingerprint.durationSec` |
| `TICKS` | `floor(DURATION_S * 6000 + 1e-6)`. Song 1 gives 1572923 and song 2 gives 1129411, the same values Notch computes from the audio itself. |
| `AUDIO` | The song has `song.json` `channel` set (LTC on the other side): `<song>\cache\music-<channel>-16.wav`, mono. Otherwise `song.json` `audio.path`. **Never** the original of an LTC song. |
| `SR`, `CHANNELS` | `SR` = `analysis.json` `sr`. `CHANNELS` = 1 for the cache WAV, otherwise the audio file's channel count. |
| `CSV` | `<song>\Lyric Visualizer\<TITLE> words.csv` |
| `SCENE_JS` | `<song>\Lyric Visualizer\StruKture Lyrics Scene.js`, as StruKture just wrote it (`LYRICS_CSV` and `SONG_LENGTH_S` filled in) |

`.aif` (AIFF) and 16-bit mono `.wav` both load in Notch's Sound Loader. Both were measured: song 1 is a 44.1 kHz stereo `.aif`, song 2 a 44.1 kHz mono `.wav`.

## 2. The template

`template/Demolition.script` is the project XML exactly as Notch Builder saved it: pure ASCII, CRLF line ends, 138034 bytes. It holds one composition (Layer) with these 12 Effects, in this order:

| # | Name | Type | Notes |
|---|---|---|---|
| 1 | Untitled Composition | `Test::Root` | Current Camera = 5 (Lyrics Camera) |
| 2 | Javascript Node | `Scripting::Javascript Node` | Javascript File = resource 2 |
| 3–5 | Lyrics Renderer, Lyrics Camera, Lyrics Light | Standard Renderer, Orbit Camera, Directional Light | |
| 6–8 | LYRIC WORD, LYRIC LINE, LYRIC NEXT | `3D::Text` | 0.47.3 sizes, centred, unlit |
| 9–10 | LYRIC SCENE region, LYRIC TEXT region | `Nodes::Region` | colours 0.047,0.231,0.333,0.7 and 0.38,0.09,0.2,0.7 |
| 11 | Song Audio | `Sound::Sound Loader` | a child of the root, Sound = resource 3, Volume 1 |
| 12 | STRUKTURE region | `Nodes::Region` | round Javascript Node + Song Audio, colour 0.22,0.22,0.26,0.7 |

Resources: 1 = words CSV (`6B320F1F-…`), 2 = StruKture Lyrics Scene.js (`57B77EFD-…`), 3 = audio (`423E2EAE-…`). The template's values are song 1's ("Low Tide 26 6.1"). Every value that changes per song is listed in section 3; everything else is copied byte for byte.

**Never add, remove or reorder an `<Effect>` block.** Measured: removing one Effect (the MCP bridge node) from the middle of a Builder-saved file made Notch log `unable to create effect` for every Effect after it, while the ones before it loaded. The classIds are evidently decoded in file order. Editing attribute and property values inside the blocks is safe, as is removing `<Resource>` blocks (Notch renumbers resource ids when it loads).

## 3. Substitutions in Demolition.script

Read the template as bytes (latin-1), substitute, write it back as bytes. Each row says how many times its pattern must match.

| # | What | Template text | Replace with | Count |
|---|---|---|---|---|
| 1 | Composition name | `<Layer name="Low Tide 26 6.1"` | `<Layer name="` + attr(`TITLE`) + `"` | 1 |
| 2 | Composition and node length | `<Segment start="0" end="1578000"` | `<Segment start="0" end="TICKS"` | 10: the Layer and nodes 1–8 and 11; the three Regions keep `end="3000"` |
| 3 | CSV resource | resource `6B320F1F-…`, `PRP name="Filename"` value | prop(`CSV` full path) | 1 |
| 4 | Script resource | resource `57B77EFD-…`, `PRP name="Filename"` value | prop(`SCENE_JS` full path) | 1 |
| 5 | Audio resource | resource `423E2EAE-…`: `Filename`, `Duration`, `Sample Rate`, `Channels` | prop(`AUDIO` path), `TICKS`, `SR`, `CHANNELS` | 1 each |
| 6 | LYRIC TEXT notes | `Low Tide 26 6.1 words.csv:` | the CSV's file name + `:` when it is ASCII with no `"`, else `the song's words CSV:` | 1 |
| 7 | Saved lyric text | the three `PRP name="Text String"` values | empty | 3 |

Notes:
- **Row 2:** the template has no per-node "Time" property groups. Builder writes "Node Time" / "Duration (Timecode)" / "Duration (Frames)" only for a node whose Time panel was used, and the `<Segment>` is what Notch reads. If a future template has them, set them to `0,TICKS`, `TICKS` and `TICKS/200` (30 fps), like the reference does.
- **Row 5:** Notch re-reads the audio's facts from the file when it loads. Measured: wrong values (100 s, 48 kHz, 1 ch) still showed 44.1 kHz, 03:08:07, with the full waveform. Write the right values anyway; they are what Notch has while the audio is offline.
- **Leave alone:** `numResources` (6). It is not the resource count: 4, 8, 9 and 6 were seen, always the `<Resource>` count plus one per 3D::Text node. A wrong value (3) loaded with no message.
- **Also leave alone:** the document guid, `<SelectedLayer>`, the Layer and Effect guids, and every classId.

### Encodings (measured)

**attr(text)**: the Layer `name` attribute. Notch reads it raw, up to the next `"`:
- `& < > '` and UTF-8 come back as they are. "Tést Ünï — 日本 & <x> 'q'" showed exactly.
- Entities are **not** decoded: `&quot;` showed as the six characters `&quot;`.
- A raw `"` ends the name. Builder itself writes one raw and then reads the name back cut short.
- Therefore: write UTF-8 bytes, replace `"` with `”` (U+201D) and control characters with a space. Characters above U+FFFF became U+FFFD when Notch set a name.

**prop(text)**: a string property's `value="…"` (Filename, Notes).
- **All ASCII:** write it as it is, except `"`, which is the byte `0xA2`.
- **Any non-ASCII character:** the byte `0xFE` followed by each UTF-16 code unit as 4 lowercase hex digits. `C:\Tést` is `\xFE` `0043003a005c005400e900730074`. This is how Builder wrote a non-ASCII Filename, and it read back.
- Paths can't contain `< > " | ? *` on Windows. `&` and `'` are plain ASCII here.

**member(path)**: a resource's zip member name.
- Drop the drive (`C:`), turn `\` into `/`, and lower-case **ASCII letters only**; Builder left `Ü` upper-case.
- Write it as UTF-8 bytes **without** the zip UTF-8 flag (0x800), as Notch does. Example: `C:\Users\you\Documents\StruKture\Songs\X\Lyric Visualizer\X words.csv` → `users/you/documents/strukture/songs/x/lyric visualizer/x words.csv`.

## 4. Zip entries

| Entry | Content | Method |
|---|---|---|
| `Demolition.script` | the substituted XML | deflate |
| member(`CSV`) | the CSV file's bytes | deflate |
| member(`SCENE_JS`) | the Scene script's bytes | deflate |
| member(`AUDIO`) | the audio file's bytes | stored (level 0) |
| member(`AUDIO` with `.fft`) | only if `<audio>.fft` exists next to the audio (Notch's analysis; see section 5) | stored |

No thumbnail (section 5). Order doesn't matter. Notch writes deflate with data descriptors (flag 0x8); plain local headers, stored members, and the reference's zip64 headers on the audio member all loaded.

## 5. Answers to the open questions

- **Stored members:** fine. Stored `.aif`, `.wav` and `.fft` loaded in Builder and the CLI.
- **Thumbnail:** not needed; a project without one opened with no message. The template's shows song 1's first line, so leave it out. Notch writes a new one the first time the user saves.
- **Disk file or member:** the member. With `reflectChanges="0"`, Builder ran the old embedded Scene.js although a newer one was on disk at that Filename. A build whose every Filename pointed to a folder that doesn't exist loaded the CSV, script and audio from the members, and the lyrics played right through. So embed the current files, and the `.dfx` works when moved. The reader's periodic `ReloadResource()` does re-read the disk file when it exists (measured with an edited copy), which is how a re-exported CSV gets picked up.
- **`numResources`:** see section 3. Copy it.
- **Audio facts:** Notch re-reads them (section 3).
- **`.fft`:** optional.
  - Without it Notch logs `FileStream::Open: Extract file failed: …\music-right-16.fft` and `Spectrum Analyser data was invalid. Regenerating..`, rebuilds the analysis in memory (~0.5 s longer load), writes nothing to disk, and embeds it on the user's first save.
  - With it (song 1), neither line appears.
  - StruKture can't make one. Notch wrote `<audio>.fft` (49 MB for 262 s stereo) next to the source file when the audio was imported in Builder, so embed one only if it exists.
- **Titles and paths with `& < > " '` or non-ASCII:** see Encodings.

## 6. What StruKture also has to do (not in the template)

1. **Write the `.dfx` only if the folder has none.** Write to a temp name, then rename, so a crash never leaves a half file that blocks the next export.
2. **Embed the Scene.js it just wrote.** Notch runs the member, not the disk file.
3. **Pick the audio per song.** Use the cache WAV for LTC songs, and check that the file exists. A song whose cache is missing needs it made first, or the build skipped.
4. **Size.** The audio is stored, so the `.dfx` is about the audio's size (song 1: 119 MB with the `.fft`; song 2: 17 MB). The reference streams the audio into the zip.
5. **Lyrics with non-ASCII characters (the reader, not the `.dfx`).**
   - Measured: `SetString("Attributes.Text String", s)` keeps only the low byte of each JS character, and 3D::Text draws those bytes as **Windows-1252**. So "é" (U+00E9) draws right, "—" (U+2014) draws as a box, and a UTF-8-encoded string draws as mojibake.
   - The CSV itself arrives as proper Unicode ("Ça—日" → codes 199, 97, 8212, 26085).
   - StruKture Lyrics.js should map each character to its cp1252 byte (U+2014 → `\u0097`, U+2019 → `\u0092`, € → `\u0080`, …) before `SetString`, and replace characters cp1252 lacks (CJK, emoji) with `?`. That rendered "— ‘q’ “dq” € …" and "Ça va — café – naïve Ñandú ß ø" correctly.
   - Note that `GetString` then reads the bytes back as UTF-8, so a read-back check must compare with the encoded string, not the original.
6. **Suggested, not required.** Set `Attributes.Extrude` 0 on the three Text nodes, in scene.js and, if you like, by substitution here. With the default 1, off-centre words show their extruded sides in the flat unlit colour and look bolder (`tests/still_s1_80s/frame.png` vs `tests/still_t4_extrude0/frame.png`).

## 7. How the template was made (to redo it)

1. In Builder 1.0.2.30, open a copy of `lyrictest_lyrics.dfx` (it has the MCP bridge node).
2. Through the bridge:
   - `CreateNode("Sound::Sound Loader")`, name it "Song Audio", `AddChild` it to the root, and set its `SetStartEndTime` to the composition.
   - `CreateNode("Nodes::Region")`, name it "STRUKTURE region", and set its Title, Notes and Colour. Set its Segment to `0..3000`.
   - Move the Javascript Node to 2143,171 and Song Audio to 2143,251.
3. File › Import Resource the song's `.aif`, then `SetString("Attributes.Sound", "<id>")`.
4. Save As `work/template_stage1.dfx`.
5. Run `python -I make_template.py work/template_stage1.dfx work/template_stage2.dfx`. This removes MCP Bridge, but that broke the effects after it (section 2), so the fix was:
   - keep the bridge block in place (`template_stage2b`);
   - open it, delete the node in the GUI, and delete its resource in the Resources panel (right-click › Delete Selected).
6. Save As `work/Lyric Visualizer TEMPLATE.dfx`, then extract `Demolition.script`.

A script-made Region sits at `rect="0 0 320 240"` (a script can't place it), so its rect was set in the XML before the last Builder save: `2043 71 2459 385`, 100 units round its two nodes.
