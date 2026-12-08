"""Check a probe build's Notch log against the song's words CSV.

The probe (build_lyric_dfx.py --probe) logs the scene once ("PROBE start ...") and every change of the three Text
Strings with the layer time. This works out, with a port of StruKture Lyrics.js at() (PREROLL = HOLD = 1 s), what
the three texts must be at every frame, and compares the changes it expects with the changes Notch logged.

    python -I tools/check_probe.py <notch.log> <words.csv> [--fps 30] [--from 0] [--to <seconds>]
"""
import argparse
import csv
import re
import sys

PREROLL = HOLD = 1.0


def load(csv_path):
    rows = list(csv.DictReader(open(csv_path, encoding="utf-8-sig", newline="")))
    words = sorted(({"s": float(r["start_s"]), "e": float(r["end_s"]), "w": r["word"], "line": float(r["line"])} for r in rows), key=lambda w: w["s"])
    lines, by = [], {}
    for r in rows:
        n = float(r["line"])
        if n not in by:
            by[n] = {"s": float(r["line_start_s"]), "e": float(r["line_end_s"]), "text": r["line_text"]}
            lines.append(by[n])
    lines.sort(key=lambda l: l["s"])
    return words, lines


def at(t, words, lines):
    L = None; li = -1; nxt = None
    for i, l in enumerate(lines):
        if l["s"] <= t < l["e"]:
            L, li = l, i
    if L is None:
        i = 0
        while i < len(lines) and not lines[i]["s"] > t:
            i += 1
        if i < len(lines) and t >= lines[i]["s"] - PREROLL:
            L, li = lines[i], i
        elif i > 0 and t < lines[i - 1]["e"] + HOLD:
            L, li = lines[i - 1], i - 1
        else:
            nxt = lines[i] if i < len(lines) else None
    W = None
    for w in words:
        if w["s"] > t:
            break
        if t < w["e"]:
            W = w
    if L is not None:
        nxt = lines[li + 1] if li + 1 < len(lines) else None
    return {"LYRIC WORD": W["w"] if W else "", "LYRIC LINE": L["text"] if L else "", "LYRIC NEXT": nxt["text"] if nxt else ""}


def main(argv=None):
    sys.stdout.reconfigure(errors="backslashreplace")
    ap = argparse.ArgumentParser()
    ap.add_argument("log"); ap.add_argument("csv")
    ap.add_argument("--fps", type=float, default=30.0)
    a = ap.parse_args(argv)
    text = open(a.log, "rb").read().decode("utf-8", "replace")
    start = [l for l in text.splitlines() if "Javascript: PROBE start" in l]
    print(start[0].split("Javascript: ", 1)[1] if start else "no PROBE start line")
    got = {}
    times = []
    for m in re.finditer(r"Javascript: PROBE t=([\d.]+) (LYRIC (?:WORD|LINE|NEXT))=(.*)", text):
        t, node, v = float(m.group(1)), m.group(2), m.group(3).rstrip("\r")
        got.setdefault(node, []).append((t, v)); times.append(t)
    if not times:
        print("no PROBE changes"); return 1
    words, lines = load(a.csv)
    t_end = max(times)
    # the frames the run updated: from the first logged time, one per 1/fps, to the last logged time
    t0 = min(times); n = int(round((t_end - t0) * a.fps))
    expected, prev = {k: [] for k in ("LYRIC WORD", "LYRIC LINE", "LYRIC NEXT")}, {}
    for k in range(n + 1):
        t = t0 + k / a.fps
        st = at(t, words, lines)
        for node, v in st.items():
            if prev.get(node) != v:
                prev[node] = v; expected[node].append((t, v))
    bad = 0
    for node in expected:
        g, e = got.get(node, []), expected[node]
        if len(g) != len(e):
            print("%s: %d changes logged, %d expected" % (node, len(g), len(e))); bad += 1
        for (tg, vg), (te, ve) in zip(g, e):
            if vg != ve or abs(tg - te) > 1.01 / a.fps:
                print("%s: logged %.3f %r, expected %.3f %r" % (node, tg, vg, te, ve)); bad += 1
                break
        print("%s: %d changes, first %r at %.3f s" % (node, len(g), next((v for t, v in g if v), ""), next((t for t, v in g if v), -1)))
    print("frames %.3f..%.3f s at %g fps: %s" % (t0, t_end, a.fps, "all changes match" if not bad else "%d mismatch(es)" % bad))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
