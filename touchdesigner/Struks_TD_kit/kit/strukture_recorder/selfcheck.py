"""StruKture Recorder self-check: measures a finished render (run by TouchDesigner's own Python via Popen).

    python selfcheck.py <movie> <expected_frames> <fps> <report.json> <ffmpeg_bin_folder> <kit_folder> [mode]

Measures, from the file itself:
- frames, video and audio duration (ffprobe);
- repeated / frozen frames (ffmpeg decodes 108x192 gray; a step below 0.2/255 counts as repeated, and runs of
  3+ are freezes, like the hitches POPtober measured in realtime captures);
- the opening low-end hit (ms to the first strong 35-140 Hz rise in the first 0.5 s: 0-60 ms = it opens on
  the drop's kick).
Writes <report.json> LAST, via a temp file + rename, so a reader never sees a half-written report. Pure Python +
numpy + the ffmpeg/ffprobe that ship with TouchDesigner: no TouchDesigner objects (it is a separate process).
"""
import json
import os
import subprocess
import sys

import numpy as np


def _run(args):
    return subprocess.run(args, capture_output=True, check=True).stdout


def main(movie, expected, fps, report, ffbin, kitdir, mode='offline'):
    sys.path.insert(0, kitdir)
    import stk_core as core
    ffprobe = os.path.join(ffbin, 'ffprobe.exe' if os.name == 'nt' else 'ffprobe')
    ffmpeg = os.path.join(ffbin, 'ffmpeg.exe' if os.name == 'nt' else 'ffmpeg')
    out = {'movie': movie, 'expected_frames': int(expected), 'fps': float(fps)}
    try:
        info = json.loads(_run([ffprobe, '-v', 'error', '-show_entries',
                                'stream=codec_type,nb_frames,duration', '-of', 'json', movie]))
        for s in info.get('streams', []):
            if s.get('codec_type') == 'video':
                out['frames'] = int(s.get('nb_frames', 0))
                out['video_s'] = float(s.get('duration', 0))
            elif s.get('codec_type') == 'audio':
                out['audio_s'] = float(s.get('duration', 0))
        raw = _run([ffmpeg, '-v', 'error', '-i', movie, '-vf', 'scale=108:192,format=gray', '-f', 'rawvideo', '-'])
        g = np.frombuffer(raw, np.uint8).reshape(-1, 192, 108).astype(np.float32)
        diffs = np.abs(np.diff(g, axis=0)).mean(axis=(1, 2)).tolist() if len(g) > 1 else []
        out['repeated'], out['runs'] = core.repeated_runs(diffs)
        out['median_step'] = float(np.median(diffs)) if diffs else 0.0
        if 'audio_s' in out:
            a = _run([ffmpeg, '-v', 'error', '-i', movie, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'])
            x = np.frombuffer(a, np.int16).astype(np.float32) / 32768.0
            out['audio_rms'] = float(np.sqrt(np.mean(x ** 2))) if x.size else 0.0
            out['onset_ms'] = core.low_onset_ms(x, 8000)
        out['mode'] = mode
        out.update(core.verdict(out, int(expected), float(fps), mode=mode))
    except Exception as e:
        out.update({'pass': False, 'failures': ['selfcheck_error'], 'error': repr(e)})
    tmp = report + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f)
    os.replace(tmp, report)                          # the sentinel: appears only when complete


if __name__ == '__main__':
    main(*sys.argv[1:8])
