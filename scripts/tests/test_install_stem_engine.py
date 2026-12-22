"""The stem engine installers, run for real with stand-in packages: nothing is downloaded, no engine is touched.

The ``fakes`` folder goes on PYTHONPATH in front of everything: a ``pip`` that only writes down what it was asked, and
a torch / torchaudio / demucs / huggingface_hub with just what the installers call. The environment is a real venv in
a folder with a space and an apostrophe in its name.

Run: ``python -m pytest scripts/tests/test_install_stem_engine.py -q``
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.strukture_helper_worker import tree_sha256

SCRIPTS = Path(__file__).resolve().parents[1]
PS1 = SCRIPTS / "install_stem_engine.ps1"
SH = SCRIPTS / "install_stem_engine.sh"
POWERSHELL = shutil.which("powershell.exe") if os.name == "nt" else None
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
needs_powershell = pytest.mark.skipif(not POWERSHELL, reason="Windows PowerShell only")

# as nvidia-smi prints them: the header line changed with driver 6xx (KMD / UMD), the CUDA number did not move
OLD_HEADER = "| NVIDIA-SMI {driver}                 Driver Version: {driver}         CUDA Version: {cuda}     |"
NEW_HEADER = "| NVIDIA-SMI {driver}                 KMD Version: {driver}        CUDA UMD Version: {cuda}     |"


def smi_text(header: str) -> str:
    rule = "+" + "-" * 89 + "+"
    return "\n".join(["Mon Jan  5 10:00:00 2026", rule, header, "|" + "-" * 41 + "+" + "-" * 47 + "|",
                      "| GPU  Name                  Driver-Model | Bus-Id          Disp.A | Volatile Uncorr. ECC |", rule, ""])


# ---------------------------------------------------------------------------------------------- the inline programs

def inline_programs(script: Path) -> list[str]:
    """Every Python program a script hands to ``-c``, itself or by a variable, as Python receives it: both shells pass
    a backslash through, and the double-quoted ones hold no double quote."""
    text = "\n".join(line for line in script.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))
    found = []
    for double, single, name in re.findall(r"""\s-c (?:"(?!\$\w+")([^"]*)"|'([^']*)'|"?\$(\w+)"?)""", text):
        found.append(double or single or re.search(rf'^\s*\$?{name} ?= ?"([^"]*)"', text, re.M)[1])
    return found


@pytest.mark.parametrize("script", [PS1, SH], ids=["ps1", "sh"])
def test_every_inline_program_compiles(script: Path) -> None:
    programs = inline_programs(script)
    assert len(programs) >= 7, programs
    for source in programs:
        compile(source, f"<{script.name}: {source[:60]}>", "exec")


@pytest.mark.parametrize("script", [PS1, SH], ids=["ps1", "sh"])
def test_no_path_is_written_into_a_program(script: Path) -> None:
    # a folder such as C:\Users\Pat O'Neil ends a quoted Python string: paths go in as arguments (sys.argv)
    for source in inline_programs(script):
        assert "$" not in source, source


# ------------------------------------------------------------------------------------------------- a run, end to end

FAKES = {
    "pip/__init__.py": "",
    "pip/__main__.py": """
        import json, os, sys
        if '--version' in sys.argv: print('pip 0 (stand-in)'); sys.exit(0)
        with open(os.environ['STK_PIP_LOG'], 'a', encoding='utf-8') as fh: fh.write(json.dumps(sys.argv[1:]) + '\\n')
        sys.exit(1 if os.environ.get('STK_PIP_FAILS') and os.environ['STK_PIP_FAILS'] in ' '.join(sys.argv) else 0)
    """,
    "torch/__init__.py": """
        import os
        class version: cuda = None
        class hub: get_dir = staticmethod(lambda: os.environ['STK_HUB'])
        __version__ = '0+standin'
    """,
    "torchaudio/__init__.py": "",
    "torchaudio/pipelines.py": """
        import os
        from pathlib import Path
        class WAV2VEC2_ASR_BASE_960H:
            @staticmethod
            def get_model():
                d = Path(os.environ['STK_HUB']) / 'checkpoints'; d.mkdir(parents=True, exist_ok=True)
                (d / 'wav2vec2_fairseq_base_ls960_asr_ls960.pth').write_bytes(b'aligner')
            @staticmethod
            def get_labels(): return ('-', '|', 'E', "'")
    """,
    "torchcodec/__init__.py": "",
    "torchcodec/decoders.py": "class AudioDecoder: pass\n",
    "demucs/__init__.py": "__version__ = '0-standin'\n",
    "demucs/pretrained.py": "def get_model(name): return name\n",
    "numpy/__init__.py": "",
    "huggingface_hub/__init__.py": """
        from pathlib import Path
        def snapshot_download(repo_id, local_dir):
            d = Path(local_dir); d.mkdir(parents=True, exist_ok=True); (d / 'model.bin').write_bytes(repo_id.encode())
    """,
}


def dedent(text: str) -> str:
    import textwrap
    return textwrap.dedent(text).lstrip("\n")


class Bench:
    """A temporary machine: the stand-in packages, an optional nvidia-smi, and an engine folder named by a person."""

    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.root = tmp / "Pat O'Neil" / "stem engine"
        self.fakes = tmp / "fakes"
        self.bin = tmp / "bin"
        self.bin.mkdir()
        self.pip_log = tmp / "pip.jsonl"
        for name, body in FAKES.items():
            path = self.fakes / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(dedent(body), encoding="utf-8")
        self.env = {**os.environ, "PYTHONPATH": str(self.fakes), "PYTHONDONTWRITEBYTECODE": "1",
                    "STK_PIP_LOG": str(self.pip_log), "STK_HUB": str(tmp / "hub"),
                    # should a real pip ever run here, it finds nothing to download
                    "PIP_NO_INDEX": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
                    "APPDATA": str(tmp / "Roaming"), "LOCALAPPDATA": str(tmp / "Local")}

    def make_venv(self) -> None:
        self.root.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(self.root)], check=True, timeout=120,
                       stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)

    def no_fake_pip(self) -> None:
        shutil.rmtree(self.fakes / "pip")

    def nvidia(self, header: str | None, query: str = "NVIDIA GeForce RTX 5090, 12.0") -> None:
        """PowerShell looks up `nvidia-smi.exe` through PATHEXT too: a .cmd by that name answers for the driver."""
        if header is not None:
            (self.bin / "header.txt").write_text(smi_text(header), encoding="ascii")
            (self.bin / "query.txt").write_text(query + "\n", encoding="ascii")
            (self.bin / "nvidia-smi.exe.cmd").write_text(
                '@if "%~1"=="" (type "%~dp0header.txt") else (type "%~dp0query.txt")\n', encoding="ascii")
        # this machine's own nvidia-smi (System32, NVSMI) stays out of the test
        self.env["PATH"] = os.pathsep.join([str(self.bin), str(Path(sys.executable).parent)])
        self.env["ProgramFiles"] = str(self.tmp / "Program Files")

    def install(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(PS1), "-Root", str(self.root), *args],
                              env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding="utf-8", errors="replace", timeout=300, creationflags=NO_WINDOW)

    @property
    def python(self) -> Path:
        return self.root / ("Scripts/python.exe" if os.name == "nt" else "bin/python3")

    def pip_calls(self) -> list[list[str]]:
        return [json.loads(line) for line in self.pip_log.read_text(encoding="utf-8").splitlines()]


@pytest.fixture
def bench(tmp_path: Path) -> Bench:
    return Bench(tmp_path)


def check_models(root: Path) -> None:
    models = root / "models"
    for name in ("faster-whisper-base", "faster-whisper-small", "wav2vec2-asr-base-960h"):
        assert (models / f"{name}.sha256").read_text(encoding="utf-8").strip() == tree_sha256(models / name), name
    aligner = models / "wav2vec2-asr-base-960h"
    assert (aligner / "model.pth").read_bytes() == b"aligner"
    assert (aligner / "labels.txt").read_text(encoding="utf-8").split("\n") == ["-", "|", "E", "'"]


@needs_powershell
def test_a_fresh_install_brings_every_model_and_the_aligner(bench: Bench) -> None:
    done = bench.install("-Device", "cpu")   # no folder yet: the installer makes the environment itself
    assert done.returncode == 0, done.stdout
    assert "WARNING" not in done.stdout and "SyntaxError" not in done.stdout, done.stdout
    check_models(bench.root)


@pytest.mark.skipif(os.name == "nt" and not (Path(os.environ.get("ProgramFiles", "")) / "Git/bin/bash.exe").is_file(), reason="needs bash")
def test_the_shell_installer_brings_every_model_and_the_aligner(bench: Bench) -> None:
    bash = str(Path(os.environ["ProgramFiles"]) / "Git/bin/bash.exe") if os.name == "nt" else "/bin/bash"
    shim = '#!/bin/bash\nexec "$STK_PYTHON" "$@"\n'
    for path in (bench.root / "bin" / "python3", bench.bin / "python3.12"):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(shim, encoding="ascii", newline="\n")
        path.chmod(0o755)
    env = {**bench.env, "STK_PYTHON": sys.executable, "PATH": str(bench.bin) + os.pathsep + bench.env["PATH"]}
    done = subprocess.run([bash, SH.as_posix(), bench.root.as_posix()], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", timeout=300, creationflags=NO_WINDOW)
    assert done.returncode == 0, done.stdout
    assert "WARNING" not in done.stdout, done.stdout
    check_models(bench.root)


# ----------------------------------------------------------------------------------------- an environment that broke

def pip_works(python: Path) -> bool:
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    return subprocess.run([str(python), "-m", "pip", "--version"], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                          creationflags=NO_WINDOW).returncode == 0


@needs_powershell
@pytest.mark.parametrize("broken", ["no pip", "its Python is gone", "made by another Python"])
def test_a_broken_environment_is_repaired_in_place(bench: Bench, broken: str) -> None:
    bench.make_venv()
    bench.no_fake_pip()
    (bench.root / "models").mkdir()
    (bench.root / "models" / "keep.bin").write_bytes(b"a downloaded model")
    package = bench.root / "Lib" / "site-packages" / "compiled_for_the_old_python"
    package.mkdir()
    cfg = bench.root / "pyvenv.cfg"
    text = cfg.read_text(encoding="utf-8")
    if broken != "no pip":
        text = re.sub(r"(?m)^(home|executable) = .*$", lambda m: f"{m[1]} = {bench.tmp / 'uninstalled'}", text)
    if broken == "made by another Python":
        text = re.sub(r"(?m)^version = .*$", "version = 3.9.9", text)
    cfg.write_text(text, encoding="utf-8")
    assert not pip_works(bench.python)
    done = bench.install("-Device", "cpu")
    assert pip_works(bench.python), done.stdout
    # with a pip that works and nothing to download, it gets past PyTorch (the stand-in) and stops at Demucs
    assert "ERROR: PyTorch install failed" not in done.stdout, done.stdout
    assert done.returncode == 5, done.stdout
    assert (bench.root / "models" / "keep.bin").read_bytes() == b"a downloaded model"
    # packages built for another Python cannot load in this one, and pip would call them already installed
    assert package.exists() == (broken != "made by another Python")


@needs_powershell
def test_a_working_environment_is_left_alone(bench: Bench) -> None:
    bench.make_venv()
    before = (bench.root / "pyvenv.cfg").stat().st_mtime_ns
    done = bench.install("-Device", "cpu")
    assert done.returncode == 0 and "repairing" not in done.stdout, done.stdout
    assert (bench.root / "pyvenv.cfg").stat().st_mtime_ns == before


# ------------------------------------------------------------------------------------------------- which PyTorch

CASES = [  # header, card and compute capability, the build
    (OLD_HEADER.format(driver="551.86", cuda="12.4"), "NVIDIA GeForce GTX 1080, 6.1", "cpu"),
    (OLD_HEADER.format(driver="566.36", cuda="12.7"), "NVIDIA GeForce RTX 4090, 8.9", "cu126"),
    (OLD_HEADER.format(driver="572.16", cuda="12.8"), "NVIDIA GeForce RTX 5090, 12.0", "cu128"),
    (OLD_HEADER.format(driver="566.36", cuda="12.7"), "NVIDIA GeForce RTX 5090, 12.0", "cpu"),
    (NEW_HEADER.format(driver="621.24", cuda="13.5"), "NVIDIA GeForce RTX 5090 Laptop GPU, 12.0", "cu132"),
    (NEW_HEADER.format(driver="600.10", cuda="13.0"), "NVIDIA GeForce RTX 3060, 8.6", "cu130"),
    (NEW_HEADER.format(driver="621.24", cuda="13.5"), "NVIDIA GeForce GTX 750, 5.0", "cu126"),
]


@needs_powershell
def test_the_build_for_the_card_and_its_driver(bench: Bench) -> None:
    """Select-TorchBuild as shipped, lifted out of the script by PowerShell's own parser."""
    bench.nvidia(CASES[0][0])
    for i, (header, query, _) in enumerate(CASES):
        (bench.tmp / f"case{i}.header").write_text(smi_text(header), encoding="ascii")
        (bench.tmp / f"case{i}.query").write_text(query + "\n", encoding="ascii")
    harness = bench.tmp / "harness.ps1"
    harness.write_text(dedent(f"""
        param([string]$Script, [string]$Cases, [string]$Bin)
        $Device = 'auto'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($Script, [ref]$null, [ref]$null)
        $fn = $ast.Find({{ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Select-TorchBuild' }}, $true)
        . ([scriptblock]::Create($fn.Extent.Text))
        for ($i = 0; $i -lt {len(CASES)}; $i++) {{
            Copy-Item "$Cases\\case$i.header" "$Bin\\header.txt" -Force
            Copy-Item "$Cases\\case$i.query" "$Bin\\query.txt" -Force
            $b = Select-TorchBuild
            Write-Output "$($b.Tag)|$($b.Reason)"
        }}
    """), encoding="ascii")
    out = subprocess.run([POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(harness), str(PS1), str(bench.tmp), str(bench.bin)],
                         env=bench.env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120, creationflags=NO_WINDOW)
    rows = [line.split("|") for line in out.stdout.splitlines() if "|" in line]
    assert [r[0] for r in rows] == [c[2] for c in CASES], out.stdout + out.stderr
    assert all(bool(reason) == (tag == "cpu") for tag, reason in rows), rows


# ------------------------------------------------------------------------------- why the stems run on the CPU, kept

def probe_note(bench: Bench) -> str:
    done = subprocess.run([str(bench.python), str(SCRIPTS / "strukture_stems_probe.py")], env=bench.env, stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, timeout=60, creationflags=NO_WINDOW)
    row = json.loads(done.stdout.splitlines()[0])
    assert row["device"] == "cpu", done.stdout + done.stderr
    return row["note"]


@needs_powershell
def test_an_old_driver_is_named_by_the_engine_check_until_an_install_changes_it(bench: Bench) -> None:
    bench.make_venv()
    bench.nvidia(OLD_HEADER.format(driver="566.36", cuda="12.7"))
    done = bench.install()
    assert done.returncode == 0, done.stdout
    assert probe_note(bench) == ("NVIDIA GeForce RTX 5090 needs a newer NVIDIA driver than this one (CUDA 12.7) - update it, "
                                 "then REINSTALL STEM ENGINE")
    # the card leaves the machine: the next install takes the sentence back
    (bench.bin / "nvidia-smi.exe.cmd").unlink()
    done = bench.install()
    assert done.returncode == 0 and "stems: CPU (no NVIDIA GPU)" in done.stdout, done.stdout
    assert probe_note(bench) == ""


@needs_powershell
def test_a_cuda_pytorch_that_does_not_install_says_so_in_the_engine_check(bench: Bench) -> None:
    bench.make_venv()
    bench.nvidia(NEW_HEADER.format(driver="621.24", cuda="13.5"))   # the stand-in torch stays the CPU build
    done = bench.install()
    assert done.returncode == 0, done.stdout
    assert any("https://download.pytorch.org/whl/cu132" in call for call in bench.pip_calls())
    note = probe_note(bench)
    assert "NVIDIA GeForce RTX 5090" in note and "REINSTALL STEM ENGINE" in note
