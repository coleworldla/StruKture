# Lyric visualizer scene (Notch)

From 0.48.0, CSV WORDS also writes a ready Notch project, **Lyric Visualizer.dfx**, into the song's Lyric Visualizer folder. Its composition is named after the song and is exactly its length, and the song's audio is embedded on a Sound Loader. It already holds this scene, in three titled Regions, with this script running in it. It is built from the Notch-saved template in `dfx/`: `dfx/SPEC.md` gives every substitution and encoding, and `frontend/src/engine/lyricsDfx.ts` does them. The rest of this page is the script itself, which the project runs and which also builds the scene in any other project.

`scene.js` is the second half of **StruKture Lyrics Scene.js**. StruKture's **LYRICS › CSV WORDS** writes that file into a song's **Lyric Visualizer** folder (0.47.1). The app puts it together from `notch/StruKture Lyrics.js`, with its `LYRICS_CSV` set to the song's words CSV, followed by this file (`lyricsVisualizerFiles` in `frontend/src/engine/lyrics.ts`).

The first time it runs in a layer it makes, under the composition's root:

- **Lyrics Renderer** (Standard Renderer), **Lyrics Camera** (Orbit Camera, Zoom Factor 1) and **Lyrics Light** (Directional Light);
- **LYRIC WORD**, **LYRIC LINE**, **LYRIC NEXT** and **LYRIC LIVE** (3D::Text, unlit, `Attributes.Justification` 2 = centred), stacked top to bottom. LYRIC LIVE (0.48.1) shows a line only while it is sung, from its first word to the end of its last; LYRIC LINE keeps PREROLL and HOLD.

All of them span the whole composition. In the Nodegraph they go in a column 340 right of the root, below the nodes already there, with the Text nodes after the other three. The gaps leave room for a box round each group: select its three nodes and press Shift+K. It then writes the lyrics into them every frame. A node it finds by name is left as it is, so styling saved in the project stays.

What Notch Builder 1.0.2.30 was measured to do (0.47.3, through the Notch MCP bridge), and what the script does about it:

| Measured | So the script |
|---|---|
| The root is a `Test::Root` named after the template ("Untitled Composition"); `FindNode("Root")` returns nothing | finds the root by type, then index 0, then the name |
| Every API call returns a new wrapper object, so `===` never matches | tells a layer by its name and the CSV by a loaded flag and its contents |
| `Set*` on a property that doesn't exist returns `undefined`; it doesn't throw | checks every write and logs the names that didn't take |
| Nodes a script makes keep the composition's length at that moment | gives them the composition's start and end, and stretches them again when it changes |
| A new composition is 30 s; `LocalTime` stops at its end | logs, once, the Composition Time (MM:SS:FF) to type |
| `Attributes.Justification` is 0 left, 1 right, 2 centre | centres the text |
| Root `Attributes.Current Camera` 4 is Orbit View, 5 the first scene camera | says to switch to Lyrics Camera (it doesn't switch it) |
| A Text node draws each byte of its text as Windows-1252, and `SetString` keeps only each character's low byte (0.48.0) | writes the lyrics as cp1252 (an em dash as 0x97); a character cp1252 lacks shows as `?` |
| With `Attributes.Extrude` 1 (the default), an off-centre word shows its extruded sides in the same unlit colour and looks bold (0.48.0) | sets Extrude 0 |
| A node a script makes lands at 0,0 in the Nodegraph, on top of the others | places each one it makes (`SetNodeGraphPosition`); nodes it finds keep their place |
| A Region or Comment a script makes can't be placed: `SetNodeGraphPosition` does nothing and `GetNodeGraphPosition` returns undefined (in the .dfx its place and size are the node's `rect`). Shift+K wraps selected nodes in a Region padded about 140 above them (title, notes) and 60 below | makes no boxes, and leaves 210 above its first node and 200 between the groups so a Shift+K box fits |

In Notch Builder: start a new project, set its Composition Time to the song's length (Edit › Node/Composition Settings, MM:SS:FF), drag the words CSV and the script into Resources, add a Javascript Node (Scripting › Javascript Node) with its Javascript File set to the script, set the root's Current Camera to Lyrics Camera, press play, then save. It logs what it made, and anything that failed, to View › Log Window. It builds even while Notch is paused, from a Timer, in a project with one layer.

Checked so far: `frontend/src/engine/notchLyricsExample.test.ts` runs it on a simulated Notch that behaves as measured above. The fixes were made by hand through the Notch MCP in Builder 1.0.2.30, and 45 samples between 71.5 s and 79.9 s matched the CSV exactly. The script itself, with these fixes, then ran in Builder: it built the scene with no false warnings, 45 samples between 71.7 s and 80.6 s matched the CSV, and its layout code put the six nodes where the test expects them. Only 1.0.2.30 was tested.
