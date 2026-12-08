"""Build one song's "Lyric Visualizer.dfx" from template/Demolition.script: the reference for StruKture's TypeScript.

    python -I build_lyric_dfx.py "C:\\Users\\you\\Documents\\StruKture\\Songs\\<song>" [--out <file.dfx>]

Without --out it writes <song>\\Lyric Visualizer\\Lyric Visualizer.dfx, and only when that folder holds no .dfx yet.
Every substitution is in SPEC.md; this file does exactly those, in that order, and checks each one hit.
Test-only switches (never in StruKture): --probe appends a logger to the embedded Scene script, --title overrides the
composition name, --thumbnail adds the template's thumbnail (it shows the template song's first line), --no-fft drops
the analysis member, --audio-facts d,sr,ch writes
other audio facts than the file's.
"""
import argparse
import json
import math
import re
import struct
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
TEMPLATE = HERE / "template" / "Demolition.script"
THUMBNAIL = HERE / "template" / "_dfx_thumbnail_.png"
TICKS_PER_SECOND = 6000
TEMPLATE_TICKS = 1578000            # the template composition's end, on the Layer and the nine timed nodes
TEMPLATE_CSV_NAME = "Low Tide 26 6.1 words.csv"
SCENE_JS = "StruKture Lyrics Scene.js"
DFX_NAME = "Lyric Visualizer.dfx"


# ---------------------------------------------------------------- encodings Notch Builder 1.0.2.30 was measured to use

def attr_value(text):
    """A Layer name attribute. Notch reads it raw, up to the next double quote: & < > ' and UTF-8 read back as they
    are, entities (&quot; &amp; ...) are NOT decoded, and a double quote ends the name (Builder writes one raw and then
    reads the name back cut short). So a double quote becomes U+201D and control characters a space."""
    text = re.sub(r"[\x00-\x1f\x7f]", " ", text).replace('"', "”")
    return text.encode("utf-8").decode("latin-1")


def prop_value(text):
    """A string property's value="..." (Filename, Notes). ASCII is written as it is, except that a double quote is the
    byte 0xA2; anything with a non-ASCII character is 0xFE followed by its UTF-16 code units as 4 lowercase hex digits."""
    if all(ord(c) < 128 for c in text):
        return text.replace('"', "\xa2")
    units = text.encode("utf-16-be")
    return "\xfe" + "".join("%04x" % (units[i] << 8 | units[i + 1]) for i in range(0, len(units), 2))


def member_name(path):
    """The zip member that holds a resource: its Filename without the drive, forward slashes, ASCII letters lowered
    (Builder leaves non-ASCII letters as they are), as UTF-8 bytes without the zip UTF-8 flag."""
    p = str(path).replace("\\", "/")
    if re.match(r"^[A-Za-z]:", p):
        p = p[2:]
    p = p.lstrip("/")
    return "".join(c.lower() if c < "\x80" else c for c in p).encode("utf-8")


class RawNameInfo(zipfile.ZipInfo):
    """A ZipInfo whose name is written as the given bytes, with no UTF-8 flag (as Notch writes members)."""
    def __init__(self, raw, date_time=(2026, 1, 1, 0, 0, 0)):
        super().__init__(raw.decode("latin-1"), date_time)
        self._raw = raw

    def _encodeFilenameFlags(self):
        return self._raw, self.flag_bits & ~0x800


# ---------------------------------------------------------------- audio facts

def audio_facts(path):
    """(frames, sample rate, channels) from a WAV or AIFF header."""
    with open(path, "rb") as f:
        head = f.read(12)
        if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            fmt, frames = None, None
            while True:
                hdr = f.read(8)
                if len(hdr) < 8:
                    break
                cid, size = hdr[:4], struct.unpack("<I", hdr[4:])[0]
                if cid == b"fmt ":
                    fmt = struct.unpack("<HHIIHH", f.read(16)); f.seek(size - 16 + (size & 1), 1)
                elif cid == b"data":
                    frames = size // (fmt[1] * fmt[5] // 8); break
                else:
                    f.seek(size + (size & 1), 1)
            return frames, fmt[2], fmt[1]
        if head[:4] == b"FORM" and head[8:12] in (b"AIFF", b"AIFC"):
            while True:
                hdr = f.read(8)
                if len(hdr) < 8:
                    break
                cid, size = hdr[:4], struct.unpack(">I", hdr[4:])[0]
                if cid == b"COMM":
                    d = f.read(size)
                    ch, frames = struct.unpack(">hI", d[:6])
                    e, m = struct.unpack(">HQ", d[8:18])           # 80-bit IEEE extended sample rate
                    sr = m * 2.0 ** ((e & 0x7FFF) - 16383 - 63)
                    return frames, int(round(sr)), ch
                f.seek(size + (size & 1), 1)
    raise ValueError("not a WAV or AIFF file: %s" % path)


# ---------------------------------------------------------------- the song

def song_inputs(song_dir):
    song = json.loads((song_dir / "song.json").read_text(encoding="utf-8"))
    analysis = json.loads((song_dir / "analysis.json").read_text(encoding="utf-8"))
    title = song["title"]
    if song.get("channel"):          # LTC on the other channel: the music-only mono copy StruKture caches
        audio = song_dir / "cache" / ("music-%s-16.wav" % song["channel"])
    else:
        audio = Path(song["audio"]["path"])
    lv = song_dir / "Lyric Visualizer"
    return {
        "title": title,
        "duration_s": float(song["fingerprint"]["durationSec"]),
        "sr": int(analysis["sr"]),
        "audio": audio,
        "csv": lv / ("%s words.csv" % title),
        "scene_js": lv / SCENE_JS,
        "out_dir": lv,
    }


PROBE = r"""
// ---- PROBE (test builds of build_lyric_dfx.py only): logs the scene once, then every Text String change with its time
var __probe = { first: true, last: {} };
var __probeUpdate = Update;
Update = function () {
    __probeUpdate();
    var L = UpdateContext.Layer, t = UpdateContext.LocalTime, i, n, v, segs = [], names = ["LYRIC WORD", "LYRIC LINE", "LYRIC NEXT"];
    if (!L) return;
    if (__probe.first) {
        __probe.first = false;
        for (i = 0; i < L.GetNumNodes(); i++) { n = L.GetNode(i); segs.push(n.GetName() + "=" + n.GetStartTime() + ".." + n.GetEndTime()); }
        Log("PROBE start t=" + t + " | layer=" + L.GetName() + " | ticks=" + L.GetStartTime() + ".." + L.GetEndTime() +
            " | camera=" + L.GetNode(0).GetInt("Attributes.Current Camera") + " | sound=" + L.FindNode("Song Audio").GetString("Attributes.Sound") +
            " | volume=" + L.FindNode("Song Audio").GetFloat("Attributes.Volume Control") + " | segments=" + segs.join(";"));
    }
    for (i = 0; i < names.length; i++) {
        n = L.FindNode(names[i]); v = n ? n.GetString("Attributes.Text String") : "(missing)";
        if (v !== __probe.last[i]) { __probe.last[i] = v; Log("PROBE t=" + t.toFixed(3) + " " + names[i] + "=" + v); }
    }
};
"""


# ---------------------------------------------------------------- the build

def sub_once(pattern, repl, text, what, count=1):
    new, n = re.subn(pattern, repl, text)
    if n != count:
        raise RuntimeError("%s: expected %d match(es), found %d" % (what, count, n))
    return new


def resource_prop(xml, class_id, prop, value):
    """Set one PRP inside the <Resource> of this classId (the template has one resource per type)."""
    m = re.search(r'<Resource id="\d+" classId="%s"[^>]*>.*?</Resource>' % class_id, xml, re.S)
    if not m:
        raise RuntimeError("no resource " + class_id)
    block = sub_once(r'(<PRP name="%s" [^>]*value=")[^"]*(")' % re.escape(prop), lambda mm: mm.group(1) + value + mm.group(2),
                     m.group(0), "%s %s" % (class_id, prop))
    return xml[:m.start()] + block + xml[m.end():]


CSV_ID, JS_ID, AUDIO_ID = "6B320F1F-48BB-4214-99B5-FF01DEDA59BA", "57B77EFD-BD3F-4E02-BEDD-C2B855089B73", "423E2EAE-BCC0-463A-8D5B-E7D2C2399C7C"


def build(song_dir, out=None, title=None, probe=False, thumbnail=False, fft="auto", audio_override=None,
          fake_root=None, num_resources=None, extrude=None):
    s = song_inputs(song_dir)
    title = title or s["title"]
    for key in ("audio", "csv", "scene_js"):
        if not s[key].is_file():
            raise FileNotFoundError("%s: %s" % (key, s[key]))
    src = {k: s[k] for k in ("audio", "csv", "scene_js")}            # where the bytes come from
    if fake_root:                                                       # test: Filenames that don't exist on disk
        for k in src:
            s[k] = Path(fake_root) / src[k].name
    frames, sr, channels = audio_facts(src["audio"])
    ticks = int(math.floor(s["duration_s"] * TICKS_PER_SECOND + 1e-6))
    ticks_from_file = frames * TICKS_PER_SECOND // sr
    if abs(ticks - ticks_from_file) > 1 or sr != s["sr"]:
        print("warning: song.json/analysis.json say %d ticks at %d Hz, the file %d ticks at %d Hz" % (ticks, s["sr"], ticks_from_file, sr))
    duration_ticks, sr_out, ch_out = audio_override or (ticks, sr, channels)

    xml = TEMPLATE.read_bytes().decode("latin-1")

    # 1. the composition: the Layer's name and length
    xml = sub_once(r'(<Layer name=")[^"]*(")', lambda m: m.group(1) + attr_value(title) + m.group(2), xml, "Layer name")
    # 2. every node's time segment that spans the composition (the Layer and nine nodes; the Regions keep 3000)
    xml = sub_once(r'(<Segment start="0" end=")%d(")' % TEMPLATE_TICKS, r"\g<1>%d\2" % ticks, xml, "segments", count=10)
    #    and the per-node Time group, where Builder wrote one (the template has none; kept for other templates)
    xml = re.sub(r'(<PRP name="Node Time" [^>]*value=")0,%d(")' % TEMPLATE_TICKS, r"\g<1>0,%d\2" % ticks, xml)
    xml = re.sub(r'(<PRP name="Duration \(Timecode\)" [^>]*value=")%d(")' % TEMPLATE_TICKS, r"\g<1>%d\2" % ticks, xml)
    xml = re.sub(r'(<PRP name="Duration \(Frames\)" [^>]*value=")%d(")' % (TEMPLATE_TICKS // 200), r"\g<1>%d\2" % (ticks // 200), xml)
    # 3. the three resources
    xml = resource_prop(xml, CSV_ID, "Filename", prop_value(str(s["csv"])))
    xml = resource_prop(xml, JS_ID, "Filename", prop_value(str(s["scene_js"])))
    xml = resource_prop(xml, AUDIO_ID, "Filename", prop_value(str(s["audio"])))
    xml = resource_prop(xml, AUDIO_ID, "Duration", str(duration_ticks))
    xml = resource_prop(xml, AUDIO_ID, "Sample Rate", str(sr_out))
    xml = resource_prop(xml, AUDIO_ID, "Channels", str(ch_out))
    # 4. the LYRIC TEXT box names the song's CSV
    xml = sub_once(re.escape(TEMPLATE_CSV_NAME + ":"), lambda m: s["csv"].name + ":" if all(ord(c) < 128 for c in s["csv"].name) and '"' not in s["csv"].name else "the song's words CSV:", xml, "LYRIC TEXT notes")
    # 5. no saved lyric text: the script writes it on the first frame
    xml = sub_once(r'(<PRP name="Text String" [^>]*value=")[^"]*(")', r"\1\2", xml, "Text String", count=3)
    if num_resources is not None:                                       # test only
        xml = sub_once(r'numResources="\d+"', 'numResources="%d"' % num_resources, xml, "numResources")
    if extrude is not None:                                             # test only
        xml = sub_once(r'(<PRP name="Extrude" [^>]*value=")\d(")', r"\g<1>%d\2" % extrude, xml, "Extrude", count=3)

    scene = src["scene_js"].read_bytes()
    if probe:
        scene = scene + PROBE.encode("ascii")
    members = [(b"Demolition.script", xml.encode("latin-1"), zipfile.ZIP_DEFLATED)]
    if thumbnail:
        members.append((b"_dfx_thumbnail_.png", THUMBNAIL.read_bytes(), zipfile.ZIP_DEFLATED))
    members += [
        (member_name(s["csv"]), src["csv"].read_bytes(), zipfile.ZIP_DEFLATED),
        (member_name(s["scene_js"]), scene, zipfile.ZIP_DEFLATED),
        (member_name(s["audio"]), None, zipfile.ZIP_STORED),          # streamed from disk, stored (level 0)
    ]
    fft_src = src["audio"].with_suffix(".fft")
    fft_path = s["audio"].with_suffix(".fft")
    if fft is True or (fft == "auto" and fft_src.is_file()):
        members.append((member_name(fft_path), None, zipfile.ZIP_STORED))

    if out is None:
        out = s["out_dir"] / DFX_NAME
        if any(p.suffix.lower() == ".dfx" for p in s["out_dir"].iterdir()):
            print("skipped: %s already holds a .dfx (it is the user's)" % s["out_dir"])
            return None
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".dfx.tmp")
    with zipfile.ZipFile(tmp, "w") as z:
        for name, data, method in members:
            info = RawNameInfo(name)
            info.compress_type = method
            if data is not None:
                z.writestr(info, data)
            else:
                path = src["audio"] if name == member_name(s["audio"]) else fft_src
                with open(path, "rb") as f, z.open(info, "w", force_zip64=True) as w:
                    while True:
                        chunk = f.read(1 << 20)
                        if not chunk:
                            break
                        w.write(chunk)
    tmp.replace(out)
    print("wrote %s: '%s', %d ticks (%.3f s), audio %s (%d Hz, %d ch)%s" % (out, title, ticks, ticks / TICKS_PER_SECOND, s["audio"].name, sr, channels, " + probe" if probe else ""))
    return out


def main(argv=None):
    sys.stdout.reconfigure(errors="backslashreplace")       # titles may hold what the console can't print
    ap = argparse.ArgumentParser()
    ap.add_argument("song_dir", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--title")
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--thumbnail", action="store_true")
    ap.add_argument("--no-fft", action="store_true")
    ap.add_argument("--audio-facts")
    ap.add_argument("--fake-root")
    ap.add_argument("--num-resources", type=int)
    ap.add_argument("--extrude", type=int)
    a = ap.parse_args(argv)
    facts = tuple(int(x) for x in a.audio_facts.split(",")) if a.audio_facts else None
    build(a.song_dir, a.out, a.title, a.probe, a.thumbnail, False if a.no_fft else "auto", facts,
          a.fake_root, a.num_resources, a.extrude)


if __name__ == "__main__":
    sys.exit(main())
