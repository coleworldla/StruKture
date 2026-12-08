# Lyric visualizer project (TouchDesigner)

`lyrics.toe` is the TouchDesigner project StruKture's **LYRICS › CSV WORDS** writes into a song's **Lyric Visualizer** folder as `Lyric Visualizer.toe` (0.47.2; `<song> lyrics.toe` in 0.47.1), beside `<song> words.csv` and `strukture_lyrics.py`. It is the same project for every song. When it opens, its `start` DAT finds the words CSV beside it and reads the song's audio file, music side and length from the song folder's `song.json`. Press play and the song plays with its lyrics on screen. StruKture writes it only into a folder with no `.toe`, so a project the user changed and saved stays theirs, whatever number TouchDesigner saved it under.

```
python make_lyrics_toe.py
```

This rebuilds `lyrics.toe` and `frontend/src/engine/lyricsToe.ts` (the same bytes as base64, which the app embeds). Run it after changing the network or the start script. It starts from TouchDesigner's own blank project and packs the network with TouchDesigner's `toeexpand` / `toecollapse` (from the default install, or `--td`), so it needs TouchDesigner installed but not running. `test_lyrics_toe.py` runs the start script on a fake TouchDesigner in a fake song folder.

The network, in `/project1`:

| Operator | What it does |
|---|---|
| `strukture_lyrics` | Text DAT synced to `strukture_lyrics.py` beside the project |
| `lyrics` | Script DAT: the lyrics at the playhead as a name / value table |
| `lyrics_chop` | Script CHOP: line, word, word_progress, line_progress, sung, live |
| `audio`, `left`, `right`, `music`, `audio_out` | The song locked to the timeline. A song with timecode on one channel plays only its music side, on both speakers |
| `line_full`, `line_sung`, `word`, `next`, `live` | Text TOPs: the dim line, the karaoke reveal over it, the word sounding now (popping), the next line, and in yellow the line only while it is sung (0.48.1) |
| `over_*`, `out1` | Put together at 1920×1080 |
| `start` | Execute DAT: finds the CSV, the audio, its music side and the length when the project opens. Keeps what the user set |
| `readme` | How to change it |

The Script operators carry the Lyrics page (Csv, Timeop, Clock, Offset, Preroll, Hold) as text and float parameters. Their Clock parameter is the song second they read: an expression of Timeop's `t_song`, or with Timeop empty the timeline's seconds. It's also their reason to cook every frame, because TouchDesigner cooks a Script operator again only when a parameter or an input changes. Timeop set to the Struks Link's out3 follows StruKture instead of the timeline.

Checked: the project round-trips through `toeexpand`, and for 0.47.3 it was run in a live TouchDesigner — that is how the Script operators were found to cook only once (hence the Clock parameter above) and the Audio File In to stay silent until it is switched to play. `test_lyrics_toe.py` runs the start script on every change.
