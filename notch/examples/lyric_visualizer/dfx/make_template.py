"""Stage 2 of the template (SPEC.md section 7): turn the project Builder saved with the scene, the audio and the
STRUKTURE Region (work/template_stage1.dfx) into the project that Builder opens and saves once more as the template.

It only removes resources and changes values Builder wrote; it invents nothing (no classIds, no guids), and it removes
no <Effect>: taking one out of the middle makes Notch fail to create every Effect after it. So the "MCP Bridge" node
stays for now and is deleted in Builder before the final save, with its resource (Resources > Delete Selected).
  - drops the lines CSV and StruKture Lyrics.js resources and their zip members,
  - places the STRUKTURE Region round the Javascript Node and Song Audio (a Region a script makes sits at 0 0 320 240
    and a script can't move it),
  - clears the three Text nodes' saved Text String (the script writes them on the first frame),
  - names the composition after the song and embeds that song's current StruKture Lyrics Scene.js.

    python -I make_template.py work/template_stage1.dfx work/template_stage2.dfx
"""
import re
import sys
import zipfile
from pathlib import Path

SONG = "Low Tide 26 6.1"
SCENE_JS = Path.home() / "Documents" / "StruKture" / "Songs" / SONG / "Lyric Visualizer" / "StruKture Lyrics Scene.js"
DROP_RESOURCES = ("lines.csv", "StruKture Lyrics.js")
STRUKTURE_RECT = "2043 71 2459 385"          # 100 round Javascript Node (2143 171) and Song Audio (2143 251), as Shift+K pads


def member_of(fn):
    p = fn.replace("\\", "/").split(":", 1)[-1].lstrip("/")
    return "".join(c.lower() if c < "\x80" else c for c in p)


def main(src, dst):
    zin = zipfile.ZipFile(src)
    xml = zin.read("Demolition.script").decode("latin-1")

    dropped = []
    for m in list(re.finditer(r'\t*<Resource id="\d+" classId="[^"]+"[^>]*>.*?</Resource>\r\n', xml, re.S)):
        fn = re.search(r'name="Filename"[^>]*value="([^"]*)"', m.group(0)).group(1)
        if fn.endswith(DROP_RESOURCES):
            dropped.append((m.group(0), fn))
    for block, fn in dropped:
        xml = xml.replace(block, "", 1)

    i = xml.index(' name="STRUKTURE region" ')
    s, e = xml.rindex("<Effect ", 0, i), xml.index(">", i)
    xml = xml[:s] + re.sub(r' rect="[^"]*"', ' rect="%s"' % STRUKTURE_RECT, xml[s:e], count=1) + xml[e:]

    xml, n = re.subn(r'(<PRP name="Text String" [^>]*value=")[^"]*(")', r"\1\2", xml)
    assert n == 3, "three Text String"
    xml, n = re.subn(r'(<Layer name=")[^"]*(")', r"\g<1>%s\2" % SONG, xml, count=1)
    assert n == 1

    drop = {member_of(fn) for _, fn in dropped}
    scene_member = member_of(str(SCENE_JS))
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename in drop:
                continue
            data = xml.encode("latin-1") if info.filename == "Demolition.script" else \
                SCENE_JS.read_bytes() if info.filename == scene_member else zin.read(info.filename)
            zout.writestr(info.filename, data, zipfile.ZIP_STORED if info.filename.endswith((".aif", ".fft", ".wav")) else zipfile.ZIP_DEFLATED)
    print("wrote", dst, "- dropped", ", ".join(Path(fn.replace("\\", "/")).name for _, fn in dropped),
          "- now open it in Builder, delete the MCP Bridge node and NotchMcpBridge.js, and Save As the template")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
