"""The release scripts' guarantees for a public release: no model weights in an installer, ASCII-only PowerShell.

Run: ``python -m pytest scripts/tests/test_release_scripts.py -q``
"""
from __future__ import annotations

from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]


def logical_lines(text: str) -> list[str]:
    """PowerShell lines with backtick continuations joined."""
    out: list[str] = []
    pending = ""
    for raw in text.splitlines():
        line = raw.rstrip()
        if line.endswith("`"):
            pending += line[:-1] + " "
            continue
        out.append(pending + line)
        pending = ""
    if pending:
        out.append(pending)
    return out


def test_package_windows_never_bundles_models():
    text = (SCRIPTS / "package-windows.ps1").read_text(encoding="utf-8")
    configures = [l for l in logical_lines(text) if "-S cpp -B" in l]
    assert len(configures) == 2, configures
    for line in configures:
        assert "-DSTRUKTURE_BUNDLE_MODELS=OFF" in line, line


def code_part(line: str) -> str:
    """The line up to a `#` comment that is not inside a quoted string."""
    quote = ""
    for i, ch in enumerate(line):
        if quote:
            if ch == quote:
                quote = ""
        elif ch in "'\"":
            quote = ch
        elif ch == "#":
            return line[:i]
    return line


def test_powershell_code_is_ascii():
    """Windows PowerShell 5.1 reads a BOM-less script as ANSI: code and literals stay ASCII (comments may not)."""
    for script in sorted(SCRIPTS.glob("*.ps1")):
        text = script.read_text(encoding="utf-8")
        in_block = False
        for n, line in enumerate(text.splitlines(), 1):
            if in_block:
                if "#>" in line:
                    in_block = False
                    line = line.split("#>", 1)[1]
                else:
                    continue
            if "<#" in line:
                in_block = "#>" not in line.split("<#", 1)[1]
                line = line.split("<#", 1)[0]
            code = code_part(line)
            assert code.isascii(), f"{script.name}:{n}: non-ASCII outside a comment: {code.strip()[:60]}"


def test_release_appends_live_show_notice():
    """Every release's notes end with the live-show notice, read from its one copy, docs/LIVE_SHOW_NOTICE.md [0.62.0]."""
    import re

    lines = logical_lines((SCRIPTS / "release.ps1").read_text(encoding="utf-8"))
    reads = [l for l in lines if "LIVE_SHOW_NOTICE.md" in code_part(l)]
    assert any(r"docs\LIVE_SHOW_NOTICE.md" in l for l in reads), reads
    assert any(re.search(r"ReadAllText\(.*\[System\.Text\.Encoding\]::UTF8\)", code_part(l)) for l in lines if "notice" in l.lower())
    last_body = max(i for i, l in enumerate(lines) if re.match(r"\s*\$body = ", code_part(l)))
    append = [i for i, l in enumerate(lines) if re.search(r"\$body \+= .*\$notice", code_part(l))]
    dry_run = next(i for i, l in enumerate(lines) if "if ($DryRun)" in l)
    assert append and last_body < append[0] < dry_run, (last_body, append, dry_run)
    notice = (SCRIPTS.parent / "docs" / "LIVE_SHOW_NOTICE.md").read_text(encoding="utf-8")
    assert notice.startswith("**Use at your own risk.** StruKture is free software")
