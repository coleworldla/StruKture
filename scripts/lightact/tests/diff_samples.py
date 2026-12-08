"""What LightAct changed between two saves - for measuring a format from samples it saved, step by step.

    python scripts/lightact/tests/diff_samples.py a.la b.la [c.la ...]

Prints, for each consecutive pair, every JSON path that was added, removed or changed (values shortened), and for a
record that appeared whole, its full shape once. Lists of LightAct objects are matched by LAId, so a record inserted
in the middle reads as one addition, not as every later item changed. Reads only; standard library only.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

SHORT = 160


def load(path: Path) -> Any:
    return json.loads(path.read_bytes().decode("utf-8-sig"))


def short(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= SHORT else text[:SHORT] + f"... ({len(text)} chars)"


def by_id(items: list) -> dict | None:
    """A list whose items all carry a distinct LAId, keyed by it; None when it is not such a list."""
    ids = [i.get("LAId") if isinstance(i, dict) else None for i in items]
    if not items or any(type(i) is not int for i in ids) or len(set(ids)) != len(ids):
        return None
    return dict(zip(ids, items))


def diff(a: Any, b: Any, path: str, out: list[str]) -> None:
    if type(a) is not type(b):
        out.append(f"~ {path}: {short(a)} -> {short(b)}")
    elif isinstance(a, dict):
        for key in a:
            if key not in b:
                out.append(f"- {path}/{key}: {short(a[key])}")
        for key in b:
            if key not in a:
                out.append(f"+ {path}/{key}: {short(b[key])}")
            else:
                diff(a[key], b[key], f"{path}/{key}", out)
        if [k for k in a if k in b] != [k for k in b if k in a]:
            out.append(f"~ {path}: field order changed")
    elif isinstance(a, list):
        ka, kb = by_id(a), by_id(b)
        if ka is not None and kb is not None or (ka is not None and not b) or (kb is not None and not a):
            ka, kb = ka or {}, kb or {}
            for i, item in ka.items():
                if i not in kb:
                    out.append(f"- {path}[LAId {i}]: {short(item)}")
            for i, item in kb.items():
                if i not in ka:
                    out.append(f"+ {path}[LAId {i}] at index {list(kb).index(i)}: {json.dumps(item, ensure_ascii=False, indent=1)}")
                else:
                    diff(ka[i], item, f"{path}[LAId {i}]", out)
            if [i for i in ka if i in kb] != [i for i in kb if i in ka]:
                out.append(f"~ {path}: order of LAIds changed")
        else:
            for index in range(max(len(a), len(b))):
                if index >= len(a):
                    out.append(f"+ {path}/{index}: {short(b[index])}")
                elif index >= len(b):
                    out.append(f"- {path}/{index}: {short(a[index])}")
                else:
                    diff(a[index], b[index], f"{path}/{index}", out)
    elif a != b:
        out.append(f"~ {path}: {short(a)} -> {short(b)}")


def ids(value: Any) -> list[int]:
    found = []
    if isinstance(value, dict):
        if type(value.get("LAId")) is int:
            found.append(value["LAId"])
        for child in value.values():
            found.extend(ids(child))
    elif isinstance(value, list):
        for child in value:
            found.extend(ids(child))
    return found


def main(argv: list[str]) -> int:
    paths = [Path(p) for p in argv]
    if len(paths) < 2:
        print(__doc__)
        return 2
    docs = [load(p) for p in paths]
    for path, doc in zip(paths, docs):
        every = [i for i in ids(doc) if i != 4294967294]
        print(f"{path.name}: {path.stat().st_size} bytes, Version {doc.get('Version')!r}, {len(every)} LAIds, highest {max(every, default=None)}")
    for (pa, a), (pb, b) in zip(zip(paths, docs), zip(paths[1:], docs[1:])):
        out: list[str] = []
        diff(a, b, "", out)
        print(f"\n=== {pa.name} -> {pb.name}: {len(out)} difference(s)")
        for line in out:
            print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
