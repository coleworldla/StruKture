"""stk_media with the stem-engine's own libraries (numpy, PyAV): frame checks and the audio mux, on synthetic media.
Skipped where numpy / PyAV are missing (a bare Python); the app runs the helper with the stem-engine interpreter."""
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

try:
    import av  # noqa: F401
    import numpy as np
except ImportError:  # pragma: no cover
    av = None

import stk_media  # noqa: E402


class RenderProgressTests(unittest.TestCase):
    """NotchRenderNodeCLI's stdout as 1.0.2.024 prints it (the NOTCH BRIDGE's runtime check, 2026-10-06)."""

    def test_frame_lines_count_the_range_and_nothing_else(self):
        p = stk_media.frame_progress
        export = ("Exporting layer Untitled Composition to C:\\x\\notch_check\\frames\\f.png: 64 x 36, 30")
        self.assertIsNone(p(export, 0, 359))
        self.assertIsNone(p("New VRAM pool allocations this frame: 4 (RT: 4, DS: 2)", 0, 359))
        self.assertEqual(p("Rendered refine 1 / 1 of frame 0 / 359. Total time for frame: 0.0105484 seconds", 0, 359), 1)
        self.assertEqual(p("Rendered frame 100 / 359 in 0.0175772 seconds", 0, 359), 101)
        self.assertEqual(p("Exported 360 frames in 8.033 seconds", 0, 359), 360)
        # a range that starts later: absolute numbers when the last one is the range's end, else counted from its start
        self.assertEqual(p("Rendered refine 1 / 1 of frame 300 / 659. Total", 300, 659), 1)
        self.assertEqual(p("Rendered refine 1 / 1 of frame 4 / 359. Total", 300, 659), 5)


@unittest.skipIf(av is None, "needs numpy and PyAV (the stem-engine Python)")
class MediaTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.d = Path(self.dir.name)

    def tearDown(self):
        self.dir.cleanup()

    def _video(self, path: Path, seconds: float = 3.0, fps: int = 30):
        with av.open(str(path), "w") as c:
            s = c.add_stream("mpeg4", rate=fps)
            s.width, s.height, s.pix_fmt = 64, 48, "yuv420p"
            for i in range(int(seconds * fps)):
                img = np.full((48, 64, 3), (i * 7) % 255, dtype=np.uint8)
                for p in s.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                    c.mux(p)
            for p in s.encode(None):
                c.mux(p)

    def _ramp_wav(self, path: Path, seconds: float = 10.0, rate: int = 48000, right: float | None = None):
        """A stereo WAV whose every sample is its own time in seconds / 10 (so the value says where it came from);
        `right`: the right side holds that value instead (a timecode side)."""
        n = int(seconds * rate)
        ramp = (np.arange(n, dtype=np.float64) / rate / 10.0 * 32767).astype(np.int16)
        other = ramp if right is None else np.full(n, int(right * 32767), dtype=np.int16)
        with av.open(str(path), "w") as c:
            s = c.add_stream("pcm_s16le", rate=rate)
            s.codec_context.layout = "stereo"
            for k in range(0, n, 4800):
                block, side = ramp[k:k + 4800], other[k:k + 4800]
                f = av.AudioFrame.from_ndarray(np.ascontiguousarray(np.stack([block, side]).T.reshape(1, -1)), format="s16", layout="stereo")
                f.sample_rate, f.pts = rate, k
                for p in s.encode(f):
                    c.mux(p)
            for p in s.encode(None):
                c.mux(p)

    def test_mux_puts_the_song_from_the_range_start_beside_the_video(self):
        video, wav, out = self.d / "v.mp4", self.d / "song.wav", self.d / "out.mov"
        self._video(video)
        self._ramp_wav(wav)
        rep = stk_media.mux_audio(video, wav, out, start_s=2.0)
        self.assertTrue(rep["ok"], rep)
        info = stk_media.probe_video(out)
        self.assertEqual([s["type"] for s in info["streams"]], ["video", "audio"])
        with av.open(str(out)) as c:
            a = np.concatenate([f.to_ndarray().reshape(-1) for f in c.decode(audio=0)]).astype(np.float64)
        a = a / (2 ** 31) if a.max() > 40000 else a / 32768.0          # s24 decodes as s32
        rate = 48000
        # stereo interleaved or planar: the first samples are the song at 2.0 s (value 0.2), 3 s of it in all
        self.assertAlmostEqual(a[0], 0.2, places=3)
        self.assertAlmostEqual(len(a) / 2 / rate, 3.0, delta=0.05)
        self.assertAlmostEqual(a[-1], 0.5, delta=0.01)

    def test_mux_takes_only_the_music_side_when_the_song_carries_timecode(self):
        video, wav = self.d / "v.mp4", self.d / "song.wav"
        self._video(video, seconds=1.0)
        self._ramp_wav(wav, seconds=4.0, right=0.7)
        for side, first in (("left", 0.1), ("right", 0.7)):
            out = self.d / f"out_{side}.mov"
            rep = stk_media.mux_audio(video, wav, out, start_s=1.0, channel=side)
            self.assertTrue(rep["ok"], rep)
            self.assertEqual(rep["channel"], side)
            with av.open(str(out)) as c:
                frames = [f.to_ndarray() for f in c.decode(audio=0)]
            a = np.concatenate([f.reshape(-1) for f in frames]).astype(np.float64)
            a = a / (2 ** 31) if np.abs(a).max() > 40000 else a / 32768.0
            # both channels carry the chosen side: the first two samples (left, right) are its value at 1.0 s
            self.assertAlmostEqual(a[0], first, places=3)
            self.assertAlmostEqual(a[1], first, places=3)

    def test_mux_into_mp4_uses_aac(self):
        video, wav, out = self.d / "v.mp4", self.d / "song.wav", self.d / "out.mp4"
        self._video(video, seconds=2.0)
        self._ramp_wav(wav, seconds=4.0)
        rep = stk_media.mux_audio(video, wav, out, start_s=0.5)
        self.assertTrue(rep["ok"], rep)
        streams = stk_media.probe_video(out)["streams"]
        self.assertEqual([(s["type"], s["codec"]) for s in streams], [("video", "mpeg4"), ("audio", "aac")])

    def test_frame_checks(self):
        opaque = np.full((4, 4, 4), 200, dtype=np.uint8)
        opaque[..., 3] = 255
        holes = opaque.copy()
        holes[0, 0, 3] = 0
        black = np.zeros((4, 4, 4), dtype=np.uint8)
        black[..., 3] = 255
        rep = stk_media.check_frames([("a", opaque), ("b", holes), ("c", black)])
        self.assertEqual((rep["alphaMin"], rep["fullyOpaque"], rep["blackFrames"]), (0, False, ["c"]))
        self.assertTrue(stk_media.check_frames([("a", opaque)])["fullyOpaque"])

    def test_stills_and_png_read_back(self):
        video = self.d / "v.mp4"
        self._video(video, seconds=3.0)
        stills = stk_media.video_stills(video, every_s=1.0)
        self.assertEqual(len(stills), 3)
        png = self.d / "f.png"
        with av.open(str(png), "w") as c:
            s = c.add_stream("png", rate=1)
            s.width, s.height, s.pix_fmt = 8, 8, "rgba"
            img = np.zeros((8, 8, 4), dtype=np.uint8)
            img[..., 3] = 255
            for p in s.encode(av.VideoFrame.from_ndarray(img, format="rgba")):
                c.mux(p)
            for p in s.encode(None):
                c.mux(p)
        self.assertEqual(int(stk_media.read_image(png)[..., 3].min()), 255)

    def test_a_missing_cli_path_is_never_returned(self):
        missing = str(self.d / "missing" / "NotchRenderNodeCLI.exe")
        found = stk_media.find_cli(missing)
        self.assertNotEqual(found, missing)
        if found:
            self.assertTrue(Path(found).is_file())


if __name__ == "__main__":
    unittest.main()
