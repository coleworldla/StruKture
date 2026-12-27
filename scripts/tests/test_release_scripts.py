"""The release scripts' guarantees for a public release: no model weights in an installer, ASCII-only PowerShell.

Run: ``python -m pytest scripts/tests/test_release_scripts.py -q``
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
ISS = SCRIPTS.parent / "installer" / "windows" / "StruKture.iss"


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


def test_package_windows_stops_when_a_program_fails():
    """A PowerShell script runs on after a program that failed: every one is followed by a look at its exit code."""
    lines = [l.strip() for l in logical_lines((SCRIPTS / "package-windows.ps1").read_text(encoding="utf-8")) if code_part(l).strip()]
    runs = [i for i, l in enumerate(lines) if l.startswith("& $")]
    assert len(runs) == 7, [lines[i] for i in runs]
    for i in runs:
        assert re.match(r"if \(\$LASTEXITCODE -ne 0\) \{ throw ", lines[i + 1]), lines[i]


def section(name: str) -> list[str]:
    """The entries of one section of StruKture.iss, comments left out."""
    text = ISS.read_text(encoding="utf-8")
    body = re.search(rf"^\[{name}\]\n(.*?)(?=^\[|\Z)", text, re.M | re.S)
    assert body, name
    return [l for l in body[1].splitlines() if l.strip() and not l.startswith(";")]


def test_an_upgrade_clears_the_old_ui_and_nothing_a_user_could_own():
    """Vite names each asset by its hash, so without this every version's bundle stays in the folder."""
    names = [re.search(r'Name: "([^"]*)"', l)[1] for l in section("InstallDelete")]
    assert names == [r"{app}\{#OldAppExe}", r"{app}\{#OldAppExe}.WebView2", r"{app}\Helpers\unreal\StruKtureLink",
                     r"{app}\UI\assets", r"{app}\UI\remote\assets"]


def test_an_upgrade_adds_no_second_firewall_rule():
    adds = [l for l in section("Run") if "advfirewall firewall add rule" in l]
    assert len(adds) == 1 and adds[0].endswith("Check: IsAdminInstallMode and FirewallRuleMissing"), adds


@pytest.mark.skipif(os.name != "nt", reason="Inno Setup is a Windows program")
def test_the_installer_script_compiles(tmp_path):
    """Inno's own compiler over StruKture.iss with stand-in files and no output (/O-): a check, no installer is made."""
    places = [Path(os.environ.get(v, "")) / sub for v, sub in (("ProgramFiles(x86)", "Inno Setup 6"), ("LOCALAPPDATA", "Programs/Inno Setup 6"))]
    places.append(Path.home() / "AppData/Local/Programs/Inno Setup 6")   # a test run with an empty LOCALAPPDATA
    iscc = next((p / "ISCC.exe" for p in places if (p / "ISCC.exe").is_file()), None)
    if iscc is None:
        pytest.skip("Inno Setup 6 is not installed")
    release = tmp_path / "Release"
    for name in ("StruKture.exe", "Helpers/a.py", "UI/index.html", "UI/assets/index-1.js"):
        (release / name).parent.mkdir(parents=True, exist_ok=True)
        (release / name).write_bytes(b"stand-in")
    done = subprocess.run([str(iscc), "/O-", "/Qp", "/DAppVersion=0.0.0", f"/DSourceDir={release}", f"/DOutputDir={tmp_path / 'out'}", str(ISS)],
                          stdin=subprocess.DEVNULL, capture_output=True, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)
    assert done.returncode == 0, (done.stdout + done.stderr).decode("utf-8", "replace")
    assert not list(tmp_path.rglob("*Setup*.exe"))
