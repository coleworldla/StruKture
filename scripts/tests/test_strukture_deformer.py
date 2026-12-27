"""strukture_deformer.py, the DeFormer stem engine: what INSTALL DEFORMER leaves behind (and does not, when it is cut short or
a file is damaged), and the files a separation writes - with a stand-in for Meta's pages, and a stand-in model where PyTorch
is installed (skipped without it).

    python -m pytest -q scripts/tests/test_strukture_deformer.py
"""
from __future__ import annotations

import hashlib
import http.client
import io
import json
import os
import re
import sys
import time
import types
import urllib.error
import wave
import zipfile
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import strukture_deformer as sd  # noqa: E402

CONTENT = {"deformer_s.pt": b"small weights", "deformer_m.pt": b"medium weights" * 9}


def source_zip(extra: dict[str, str] | None = None) -> bytes:
    top = f"DeFormer-{sd.COMMIT}/"
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as bundle:
        files = {"deformer/__init__.py": "__version__ = '1.0.0'\n", "deformer/model/__init__.py": "", "LICENSE": "CC BY-NC 4.0\n",
                 "scripts/train.py": "raise SystemExit\n", "README.md": "#\n", **(extra or {})}
        for name, text in files.items():
            bundle.writestr(top + name, text)
    return data.getvalue()


class Pages:
    """Meta's pages: the source zip and the two models; `asked` holds what was fetched."""

    def __init__(self, archive: bytes | None = None, **models: bytes):
        self.archive, self.asked = archive or source_zip(), []
        self.models = {**CONTENT, **{f"{k}.pt": v for k, v in models.items()}}

    def __call__(self, url, out, progress):
        self.asked.append(url.rsplit("/", 1)[-1])
        data = self.archive if url == sd.SOURCE_URL else self.models[url.removeprefix(sd.MODELS_URL)]
        out.write(data)
        progress(len(data))


@pytest.fixture(autouse=True)
def small_models(monkeypatch):
    monkeypatch.setattr(sd, "MODELS", {
        name: {"file": m["file"], "bytes": len(CONTENT[m["file"]]), "sha256": hashlib.sha256(CONTENT[m["file"]]).hexdigest()}
        for name, m in sd.MODELS.items()})
    path = list(sys.path)
    yield
    sys.path[:] = path
    for name in [n for n in sys.modules if n == "deformer" or n.startswith("deformer.")]:
        del sys.modules[name]


def test_an_install_leaves_the_code_both_models_and_the_marker(tmp_path, capsys):
    home = tmp_path / "deformer"
    assert sd.install(home, Pages()) == 0
    assert (home / "src" / "deformer" / "__init__.py").is_file() and (home / "src" / "LICENSE").is_file()
    assert not (home / "src" / "scripts").exists()   # the package and its licence, not the rest of the repository
    marker = json.loads((home / sd.MARKER).read_text())
    assert (marker["version"], marker["commit"]) == ("1.0.0", sd.COMMIT)
    for name, file in (("deformer-s", "deformer_s.pt"), ("deformer-m", "deformer_m.pt")):   # what the app checks a model by
        assert marker["models"][name] == {"file": file, "sha256": hashlib.sha256((home / file).read_bytes()).hexdigest()}
    assert not list(home.glob("*.part"))
    said = capsys.readouterr().out
    percents = [int(p) for p in re.findall(r"^::progress (\d+) ", said, re.M)]
    assert percents == sorted(percents) and percents[-1] == 100
    assert "non-commercial" in said


def test_a_model_that_is_already_there_is_not_downloaded_again(tmp_path):
    home = tmp_path / "deformer"
    home.mkdir()
    (home / "deformer_m.pt").write_bytes(CONTENT["deformer_m.pt"])
    pages = Pages()
    assert sd.install(home, pages) == 0
    assert "deformer_s.pt" in pages.asked and "deformer_m.pt" not in pages.asked


def test_a_damaged_model_is_refused_and_takes_the_old_marker_with_it(tmp_path, capsys):
    home = tmp_path / "deformer"
    assert sd.install(home, Pages()) == 0
    (home / "deformer_m.pt").unlink()
    assert sd.install(home, Pages(deformer_m=b"x" * len(CONTENT["deformer_m.pt"]))) == 3
    assert not (home / sd.MARKER).exists() and not (home / "deformer_m.pt").exists() and not list(home.glob("*.part"))
    assert "arrived damaged" in capsys.readouterr().out


@pytest.mark.parametrize("error", [urllib.error.URLError("no network"), http.client.IncompleteRead(b"half")])
def test_a_reinstall_without_a_network_leaves_the_one_that_works(tmp_path, capsys, error):
    home = tmp_path / "deformer"
    assert sd.install(home, Pages()) == 0

    def offline(url, out, progress):
        raise error
    assert sd.install(home, offline) == 3
    assert (home / sd.MARKER).is_file() and (home / "src" / "deformer" / "__init__.py").is_file()
    assert "ERROR: DeFormer did not install" in capsys.readouterr().out


def test_a_page_behind_a_sign_in_says_what_to_do(tmp_path, capsys):
    def closed(url, out, progress):
        if url == sd.SOURCE_URL:
            return Pages()(url, out, progress)
        raise urllib.error.HTTPError(url, 401, "Unauthorized", {}, None)
    assert sd.install(tmp_path / "deformer", closed) == 3
    said = capsys.readouterr().out
    assert "answered 401" in said and str(tmp_path / "deformer") in said


@pytest.mark.parametrize("name", ["deformer/../../evil.py", "deformer/C:evil.py", "deformer/..\\evil.py"])
def test_a_name_that_leaves_the_folder_is_refused(tmp_path, name):
    assert sd.install(tmp_path / "deformer", Pages(source_zip({name: "x"}))) == 3
    assert not list(tmp_path.rglob("*evil*"))


# ---------- a separation, with a stand-in for the model ----------

RATE = 1000


@pytest.fixture
def fake_deformer(monkeypatch):
    torch = pytest.importorskip("torch")

    class Model(torch.nn.Module):
        cfg = types.SimpleNamespace(sample_rate=RATE, segment_samples=4 * RATE, sources=list(sd.BASE + sd.PARTS))
        fusions, bottleneck = (), types.SimpleNamespace(blocks=())

        def forward(self, x):
            return x

    class Separator:
        def __init__(self, model):
            self.model = model

        def _window_starts(self, n):
            return list(range(0, n - 4 * RATE + 1, 2 * RATE))

        def separate(self, wav, rate):
            for start in self._window_starts(wav.shape[-1]):
                self.model(wav[None, :, start:start + 4 * RATE])
            level = {"drums": 0.2, "bass": 0.1, "vocals": 0.3, "e_guitar": 0.05, "piano": 0.02}
            return {name: torch.full((2, wav.shape[-1]), level.get(name, 0.0001)) for name in self.model.cfg.sources}

    module = types.ModuleType("deformer")
    module.Separator, module.load_model = Separator, lambda path, device: Model().to(device)
    monkeypatch.setitem(sys.modules, "deformer", module)
    monkeypatch.setattr(sd, "read_song", lambda path: (torch.zeros(2, 12 * RATE), RATE))
    return module


def level_of(path: Path) -> tuple[int, int, float]:
    with wave.open(str(path), "rb") as song:
        frames = song.readframes(song.getnframes())
        return song.getnchannels(), song.getnframes(), int.from_bytes(frames[:2], "little", signed=True) / 32767


def test_a_separation_writes_the_four_and_the_parts_that_play(tmp_path, fake_deformer, capsys):
    out = tmp_path / "stems"
    assert sd.main(["--home", str(tmp_path), "--model", "deformer-m", "--device", "cpu", "-o", str(out), "song.wav"]) == 0
    # seven instruments the song does not have are silent: no files for them
    assert sorted(p.stem for p in out.iterdir()) == ["bass", "drums", "e_guitar", "other", "piano", "vocals"]
    channels, frames, level = level_of(out / "other.wav")
    assert (channels, frames) == (2, 12 * RATE)
    assert level == pytest.approx(0.05 + 0.02 + 7 * 0.0001, abs=1e-4)   # OTHER is all nine, the silent ones too
    percents = [int(p) for p in re.findall(r"separating with DeFormer on the CPU: (\d+)%", capsys.readouterr().out)]
    assert percents[0] == 0 and percents == sorted(percents) and percents[-1] == 99


@pytest.mark.parametrize("gain", [1.0, 0.01])   # a loud master, and the same song 40 dB down
def test_a_faint_trace_of_an_instrument_is_not_a_part_however_loud_the_song(gain):
    torch = pytest.importorskip("torch")
    level = {"drums": 0.5, "keys": 0.1, "wind": 0.02, "strings": 0.005}   # wind 30 dB under the song, strings 42
    stems = {name: torch.full((2, 3 * RATE), gain * level.get(name, 0.0)) for name in sd.BASE + sd.PARTS}
    assert [name for name, _ in sd.stems_to_write(stems, RATE)] == ["drums", "bass", "vocals", "other", "keys", "wind"]


def test_a_silent_song_has_no_parts():
    torch = pytest.importorskip("torch")
    stems = {name: torch.zeros(2, RATE) for name in sd.BASE + sd.PARTS}
    assert [name for name, _ in sd.stems_to_write(stems, RATE)] == ["drums", "bass", "vocals", "other"]


def test_a_song_nothing_can_read_says_so_in_a_line(tmp_path, fake_deformer, monkeypatch, capsys):
    def broken(path):
        raise RuntimeError("unsupported codec")
    monkeypatch.setattr(sd, "read_song", broken)
    assert sd.main(["--home", str(tmp_path), "--device", "cpu", "-o", str(tmp_path / "stems"), "song.wma"]) == 7
    assert "ERROR: could not read song.wma: unsupported codec" in capsys.readouterr().out


def test_a_gpu_separation_without_a_gpu_says_so(tmp_path, fake_deformer, monkeypatch, capsys):
    import torch
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    assert sd.main(["--home", str(tmp_path), "-o", str(tmp_path / "stems"), "song.wav"]) == 5
    assert "needs the NVIDIA GPU" in capsys.readouterr().out


# ---------- the GPU, and a computer that goes down with it ----------

@pytest.fixture
def gpu(fake_deformer, monkeypatch):
    """A GPU for the stand-in model, 10 GB of its 24 free: the check says yes, and the model stays on the CPU."""
    import torch
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "mem_get_info", lambda: (10 << 30, 24 << 30))
    fake_deformer.limits = []
    monkeypatch.setattr(torch.cuda, "set_per_process_memory_fraction", fake_deformer.limits.append)
    load = fake_deformer.load_model
    fake_deformer.load_model = lambda path, device: load(path, "cpu")
    return fake_deformer


def on_the_gpu(home: Path) -> int:
    return sd.main(["--home", str(home), "--device", "cuda", "-o", str(home / "stems"), "song.wav"])


def test_the_marker_stands_while_the_gpu_works_and_goes_with_it(tmp_path, gpu, monkeypatch):
    seen, separate = [], gpu.Separator.separate

    def watch(self, wav, rate):
        seen.append((tmp_path / sd.GPU_RUN).is_file())
        return separate(self, wav, rate)
    monkeypatch.setattr(gpu.Separator, "separate", watch)
    assert on_the_gpu(tmp_path) == 0
    assert seen == [True] and not (tmp_path / sd.GPU_RUN).exists()

    def out_of_memory(self, wav, rate):
        raise RuntimeError("CUDA out of memory")
    monkeypatch.setattr(gpu.Separator, "separate", out_of_memory)
    with pytest.raises(RuntimeError):
        on_the_gpu(tmp_path)
    assert not (tmp_path / sd.GPU_RUN).exists()   # it failed, but the computer is still up


def test_after_a_run_that_took_the_computer_down_the_gpu_is_left_alone(tmp_path, gpu, monkeypatch, capsys):
    def never(path, device):
        raise AssertionError("the GPU was used again")
    monkeypatch.setattr(gpu, "load_model", never)
    left = tmp_path / sd.GPU_RUN
    left.write_text("deformer-m")
    before_boot = sd.booted_at() - 60
    os.utime(left, (before_boot, before_boot))
    for _ in range(2):   # and it stays that way
        assert on_the_gpu(tmp_path) == 8
        assert left.is_file()
    said = capsys.readouterr().out
    assert "restarted" in said and "REINSTALL DEFORMER" in said


def test_a_marker_from_a_run_that_was_only_stopped_does_not_count(tmp_path, gpu, monkeypatch):
    monkeypatch.setattr(sd, "booted_at", lambda: time.time() - 3600)
    (tmp_path / sd.GPU_RUN).write_text("deformer-m")
    assert on_the_gpu(tmp_path) == 0


def test_a_gpu_run_stays_inside_the_memory_that_is_free(tmp_path, gpu):
    assert on_the_gpu(tmp_path) == 0
    assert len(gpu.limits) == 1 and 8 / 24 < gpu.limits[0] < 10 / 24   # past it Windows spills into the PC's own memory


def test_a_gpu_with_too_little_memory_says_so(tmp_path, gpu, monkeypatch, capsys):
    import torch

    def full(self, wav, rate):
        raise torch.cuda.OutOfMemoryError("CUDA out of memory")
    monkeypatch.setattr(gpu.Separator, "separate", full)
    assert on_the_gpu(tmp_path) == 9
    said = capsys.readouterr().out
    assert "ERROR: the GPU ran out of memory: 10 GB was free, and this model needs about 10." in said and "DeFormer small" in said
    assert not (tmp_path / sd.GPU_RUN).exists()


def test_the_largest_layers_work_in_small_pieces_and_give_the_same():
    torch = pytest.importorskip("torch")
    stems, rows = [], []

    class Fusion:
        def _fuse(self, x, skip):
            stems.append((len(x), len(skip)))
            return 2 * x + skip

    class Layer:
        def forward(self, x):
            rows.append(len(x))
            return x + x.mean(-2, keepdim=True)   # each row looks along its own tokens
    block = types.SimpleNamespace(time_attn=Layer(), freq_attn=Layer(), mlp=Layer())
    model = types.SimpleNamespace(fusions=[Fusion()], bottleneck=types.SimpleNamespace(blocks=[block]))
    x, skip = torch.randn(12, 4, 5, 6), torch.randn(12, 4, 5, 6)
    sd.in_small_pieces(model)
    assert torch.equal(model.fusions[0]._fuse(x, skip), 2 * x + skip)
    assert stems == [(1, 1)] * 12
    # attention gets [rows, tokens, channels], the MLP [1, stems, frequencies, times, channels]
    for layer, shape in ((block.time_attn, (70, 9, 4)), (block.mlp, (1, 12, 7, 9, 4))):
        x = torch.randn(shape)
        rows.clear()
        assert torch.equal(layer.forward(x), x + x.mean(-2, keepdim=True))
        assert max(rows) == sd.ROWS_AT_ONCE and sum(rows) == x.numel() // (9 * 4)


def test_a_reinstall_lets_the_gpu_try_again(tmp_path):
    home = tmp_path / "deformer"
    home.mkdir()
    (home / sd.GPU_RUN).write_text("deformer-m")
    assert sd.install(home, Pages()) == 0
    assert not (home / sd.GPU_RUN).exists()


def test_the_boot_time_is_in_the_past_and_holds_still():
    first = sd.booted_at()
    assert first < time.time() and abs(sd.booted_at() - first) < 2
