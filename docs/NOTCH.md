# Notch: transport control from StruKture

Notch Standalone can be driven over OSC (manual.notch.one › Reference › Devices
& protocols › OSC › OSC Transport Control). StruKture's TRANSPORT app preset
**Notch · Standalone transport** [0.17.34] speaks exactly that vocabulary.

## Notch side

1. Export the scene as a Standalone. Builder ignores transport commands.
2. In the Standalone: Project › Settings › OSC — tick **OSC Enabled** and
   **Transport Enabled**, enter the UDP port, OK.
3. View › Connection Monitor shows the packets arriving on that port.
4. Layer switching over OSC does nothing while **Keyboard Transport** is on.

## StruKture side

Settings › TRANSPORT › the **Notch** row (preset Notch · Standalone transport):
host = the Standalone's machine, port = the port above, switch it on.

| StruKture | Notch receives | Argument |
|---|---|---|
| ▶ play (and FOLLOW starting a song) | `/notch/transport/play` | int 1 (OSC `true` with OSC BOOLEANS on) |
| ⏸ pause | `/notch/transport/pause` | 1 |
| stop (end of song, song switch) | `/notch/transport/pause`, then `/notch/transport/reset` | 1, 1 — Notch has no stop: pause, then time zero |
| seek | `/notch/transport/time` | float seconds |
| STREAM POSITION (off by default) | `/notch/transport/time` | float seconds, every send interval |
| song becomes active · before play | `/notch/transport/layer` | int, the layer index typed for the song (PER-SONG) |

- Notch documents the transport commands as `bool`. By default StruKture
  sends 1, the way TouchDesigner and most OSC senders express a boolean; the
  **OSC BOOLEANS** toggle in the row switches to the OSC true type tag (`,T`)
  for a receiver that insists on it. Times are always sent as float, including
  whole seconds.
- **PER-SONG**: switch it on and type each set-list song's layer index (from 0)
  in its field. The layer message goes out when the song is selected in the
  set list and again just before play; a song without an index sends none and
  Notch stays on its current layer.
- STREAM POSITION makes Notch chase StruKture's playhead by re-setting the time
  every 66 ms (Settings › OSC & NETWORK › Send interval). Leave it off unless
  the scene needs to follow scrubbing; a seek is sent on every jump anyway.
- Every address stays editable under ▾ ADDRESSES. Custom addresses keep the
  same argument rules.
