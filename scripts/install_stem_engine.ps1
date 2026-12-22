# StruKture — managed stem engine installer (Windows)
#
# Creates a private Python virtual environment with Demucs so the desktop app can
# separate real DRUMS / BASS / VOCALS / OTHER stems: PyTorch with CUDA when an
# NVIDIA GPU passes a test separation (GPU STEMS, 0.52.2), else the CPU PyTorch.
# Run by the app (Settings › MODELS › INSTALL STEM ENGINE) or by hand:
#   powershell -ExecutionPolicy Bypass -File install_stem_engine.ps1 [-Root <folder>] [-Device auto|cpu]
#
# Needs Python 3.10 – 3.12 on this machine (https://www.python.org/downloads/windows/,
# tick "Add python.exe to PATH"). Downloads roughly 300 MB of packages (about 3 GB
# with the CUDA PyTorch) and the htdemucs model (~80 MB) on first run. Run again,
# it swaps the PyTorch build when the machine wants the other one.
param(
    [string]$Root = "$env:LOCALAPPDATA\StruKture\stem-engine",
    # auto: the CUDA PyTorch when an NVIDIA GPU can run it, else the CPU one; cpu: always the CPU one
    [ValidateSet('auto', 'cpu')][string]$Device = 'auto'
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Test-PythonVersion([string]$exe) {
    try {
        $v = & $exe -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $v) { return $false }
        $parts = $v.Trim().Split('.')
        $major = [int]$parts[0]; $minor = [int]$parts[1]
        return ($major -eq 3 -and $minor -ge 10 -and $minor -le 12)
    } catch { return $false }
}

# $First: the version an existing environment was made with - its packages load in no other
function Find-Python([string]$First) {
    $versions = @('3.12', '3.11', '3.10')
    if ($versions -contains $First) { $versions = @($First) + @($versions | Where-Object { $_ -ne $First }) }
    foreach ($ver in $versions) {
        try {
            $p = & py "-$ver" -c "import sys; print(sys.executable)" 2>$null
            if ($LASTEXITCODE -eq 0 -and $p -and (Test-Path $p.Trim())) { return $p.Trim() }
        } catch {}
    }
    foreach ($name in @('python', 'python3')) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd -and (Test-PythonVersion $cmd.Source)) { return $cmd.Source }
    }
    foreach ($ver in $versions.Replace('.', '')) {
        foreach ($base in @("$env:LOCALAPPDATA\Programs\Python\Python$ver", "$env:ProgramFiles\Python$ver")) {
            $exe = Join-Path $base 'python.exe'
            if ((Test-Path $exe) -and (Test-PythonVersion $exe)) { return $exe }
        }
    }
    return $null
}

# The PyTorch build the stems run on: the newest CUDA build this NVIDIA card and its driver can use, else the CPU
# build. The driver's CUDA version caps the build; the card's compute capability picks the builds with kernels for
# it (RTX 50 needs CUDA 12.8 or newer, CUDA 13 dropped cards older than Turing). The GPU test after the model
# download has the last word. Reason: the sentence Settings shows beside CPU (Save-StemsNote); '' when there is no
# NVIDIA card or the CPU was asked for - nothing to explain.
function Select-TorchBuild {
    $cpu = @{ Tag = 'cpu'; Cuda = ''; Gpu = ''; Reason = '' }
    if ($Device -eq 'cpu') { return $cpu }
    $smi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue).Source
    # older drivers keep it outside PATH
    if (-not $smi) { $smi = Join-Path $env:ProgramFiles 'NVIDIA Corporation\NVSMI\nvidia-smi.exe'; if (-not (Test-Path $smi)) { $smi = $null } }
    if (-not $smi) { return $cpu }
    $query = @(& $smi --query-gpu=name,compute_cap --format=csv,noheader 2>$null)
    if ($LASTEXITCODE -ne 0 -or $query.Count -eq 0 -or -not $query[0]) { $cpu.Reason = 'the NVIDIA driver did not answer - update or reinstall it, then REINSTALL STEM ENGINE'; return $cpu }
    # with two cards, CUDA's first device (the one the stems use) is the fastest: build for the newest card
    $cap = 0
    foreach ($line in $query) {
        $parts = ([string]$line).Split(',')
        if ($parts.Count -lt 2) { continue }
        $c = 0
        try { $c = [int][math]::Round([double]::Parse($parts[1].Trim(), [Globalization.CultureInfo]::InvariantCulture) * 10) } catch {}
        if (-not $cpu.Gpu -or $c -gt $cap) { $cap = [math]::Max($cap, $c); $cpu.Gpu = $parts[0].Trim() }
    }
    # "CUDA Version: 12.8"; from the 6xx drivers "CUDA UMD Version: 13.5"
    $version = [regex]::Match(((& $smi 2>$null) -join "`n"), 'CUDA (?:UMD )?Version:\s*(\d+)\.(\d+)')
    if (-not $version.Success -or $cap -eq 0) { $cpu.Reason = "$($cpu.Gpu) did not report its CUDA version - update the NVIDIA driver, then REINSTALL STEM ENGINE"; return $cpu }
    $driver = [int]$version.Groups[1].Value * 10 + [int]$version.Groups[2].Value
    # tag, the CUDA it needs from the driver (x10) and as PyTorch names it, lowest and highest compute capability (x10)
    $builds = @(
        @('cu132', 132, '13.2', 75, 999),
        @('cu130', 130, '13.0', 75, 999),
        @('cu128', 128, '12.8', 70, 999),
        @('cu126', 126, '12.6', 50, 99))
    foreach ($b in $builds) {
        if ($driver -ge $b[1] -and $cap -ge $b[3] -and $cap -le $b[4]) {
            return @{ Tag = $b[0]; Cuda = $b[2]; Gpu = $cpu.Gpu; Reason = '' }
        }
    }
    $driverCuda = "$($version.Groups[1].Value).$($version.Groups[2].Value)"
    if ($cap -lt 50) { $cpu.Reason = "$($cpu.Gpu) is too old for PyTorch's GPU builds" }
    else { $cpu.Reason = "$($cpu.Gpu) needs a newer NVIDIA driver than this one (CUDA $driverCuda) - update it, then REINSTALL STEM ENGINE" }
    return $cpu
}

# The CUDA version the installed PyTorch was built for ('cpu' for the CPU build, '' when there is none).
function Get-InstalledTorch {
    $out = @(& $vpy -c "import torch; print(torch.version.cuda or 'cpu')" 2>$null)
    if ($LASTEXITCODE -ne 0 -or $out.Count -eq 0) { return '' }
    return ([string]$out[-1]).Trim()
}

# Installs the build's torch + torchaudio; true only when the installed PyTorch is then that build. An installed PyTorch
# of the other build is replaced with --force-reinstall (pip would keep it otherwise): pip downloads the new one before
# it removes the old, so a failed download or a locked file leaves the working engine as it was. pip's output goes to
# the host - in PowerShell a function's output is its return value.
function Install-Torch($build) {
    $want = if ($build.Tag -eq 'cpu') { 'cpu' } else { $build.Cuda }
    $have = Get-InstalledTorch
    $swap = @()
    if ($have -and $have -ne $want) {
        Write-Host "replacing the installed PyTorch ($have) with the $($build.Tag) build..."
        Write-Host '::swap begin'   # the app's CANCEL waits from the first package pip takes away until both are in place
        $swap = @('--force-reinstall', '--no-deps')
    }
    $index = "https://download.pytorch.org/whl/$($build.Tag)"
    if ($build.Tag -eq 'cpu') {
        & $vpy -m pip install torch torchaudio --index-url $index @swap --disable-pip-version-check | Out-Host
    } else {
        & $vpy -m pip install torch --index-url $index @swap --disable-pip-version-check | Out-Host
        if ($LASTEXITCODE -eq 0) {
            # torchaudio from the same index; the newest indexes carry none, so then PyPI's 2.11 (one build for every
            # torch from 2.11), without letting pip touch the CUDA torch
            & $vpy -m pip install torchaudio --index-url $index @swap --disable-pip-version-check | Out-Host
            if ($LASTEXITCODE -ne 0) {
                Write-Host "no torchaudio for $($build.Tag) - installing the one from PyPI"
                & $vpy -m pip install "torchaudio==2.11.*" --no-deps --force-reinstall --disable-pip-version-check | Out-Host
            }
        }
    }
    # a swap skipped torch's own requirements: add any the new build needs that are missing
    if ($swap.Count -gt 0) {
        & $vpy -m pip install torch --index-url $index --disable-pip-version-check | Out-Host
        Write-Host '::swap end'
    }
    return ((Get-InstalledTorch) -eq $want)
}

# Why the stems run on the CPU of a computer with an NVIDIA card, kept for strukture_stems_probe.py (the app's engine
# check: Settings > MODELS > Stem engine); no file when there is nothing to explain.
function Save-StemsNote([string]$text) {
    $file = Join-Path $Root 'stems_note.txt'
    if ($text) { Set-Content -LiteralPath $file -Value $text -Encoding UTF8 }
    elseif (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
}

# python.exe alone does not make an environment: an install cut short leaves one without pip, and once the Python it
# was made from is uninstalled it cannot start.
function Test-Environment {
    if (-not (Test-Path $vpy)) { return $false }
    try { & $vpy -m pip --version 2>$null | Out-Null } catch { return $false }
    return ($LASTEXITCODE -eq 0)
}

# The version ('3.12') of the Python an existing environment was made with, '' without one.
function Get-EnvironmentVersion {
    $cfg = Join-Path $Root 'pyvenv.cfg'
    if (-not (Test-Path $cfg)) { return '' }
    return [regex]::Match([string](Get-Content $cfg -Raw), '(?m)^version\s*=\s*(\d+\.\d+)').Groups[1].Value
}

Write-Host "== StruKture stem engine =="
Write-Host "target: $Root"
$madeWith = Get-EnvironmentVersion
$py = Find-Python $madeWith
if (-not $py) {
    Write-Host "ERROR: Python 3.10-3.12 was not found. Install it from https://www.python.org/downloads/windows/ (tick 'Add python.exe to PATH'), then run INSTALL STEM ENGINE again."
    exit 2
}
Write-Host "python: $py"
Write-Host "::progress 2 Python found"

$vpy = Join-Path $Root 'Scripts\python.exe'
if (-not (Test-Environment)) {
    # always in place, never cleared: the downloaded models live in this folder too
    if (Test-Path $vpy) {
        Write-Host "::progress 4 repairing the Python environment"
        Write-Host "the Python environment is incomplete - repairing it, the downloaded models stay..."
        try { & $vpy -m ensurepip --upgrade --default-pip 2>$null | Out-Null } catch {}
    } else {
        Write-Host "::progress 4 creating the Python environment"
        Write-Host "creating virtual environment..."
    }
    if (-not (Test-Environment)) {
        # packages compiled for another Python version do not load in this one, and pip would call them installed
        $makeWith = [string](& $py -c "import sys; print('%d.%d' % sys.version_info[:2])")
        $packages = Join-Path $Root 'Lib\site-packages'
        if ($madeWith -and $makeWith -and $madeWith -ne $makeWith -and (Test-Path $packages)) {
            Write-Host "its packages were for Python $madeWith, this is Python $makeWith - installing them again"
            Remove-Item -LiteralPath $packages -Recurse -Force
        }
        & $py -m venv $Root
    }
    if (-not (Test-Environment)) { Write-Host "ERROR: could not create the virtual environment"; exit 3 }
}

Write-Host "::progress 7 upgrading pip"
Write-Host "upgrading pip..."
& $vpy -m pip install --upgrade pip --disable-pip-version-check
$build = Select-TorchBuild
$gpu = $build.Gpu
if ($build.Tag -eq 'cpu') {
    $why = if ($build.Reason) { $build.Reason } elseif ($Device -eq 'cpu') { 'chosen with -Device cpu' } else { 'no NVIDIA GPU' }
    Write-Host "stems: CPU ($why)"
    Write-Host "::progress 10 installing PyTorch (about 200 MB)"
    Write-Host "installing PyTorch (CPU)..."
} else {
    Write-Host "stems: $($build.Gpu) - PyTorch for CUDA $($build.Cuda)"
    Write-Host "::progress 10 installing PyTorch for the NVIDIA GPU (about 3 GB)"
    Write-Host "installing PyTorch with CUDA $($build.Cuda) for $($build.Gpu) (about 3 GB)..."
}
if (-not (Install-Torch $build)) {
    if ($build.Tag -eq 'cpu') { Write-Host "ERROR: PyTorch install failed"; exit 4 }
    Write-Host "WARNING: the CUDA PyTorch did not install; installing the CPU one - stems run on the CPU"
    $build = @{ Tag = 'cpu'; Cuda = ''; Gpu = $gpu; Reason = "the PyTorch for $gpu did not install - REINSTALL STEM ENGINE tries again" }
    if (-not (Install-Torch $build)) { Write-Host "ERROR: PyTorch install failed"; exit 4 }
}
Write-Host "::progress 34 installing Demucs"
Write-Host "installing Demucs..."
# torchcodec 0.12 - 0.17 reads with every torch from 2.11 (the CUDA 12.8 build stops at 2.11); a later one may not
& $vpy -m pip install numpy demucs "torchcodec>=0.12,<0.18" --disable-pip-version-check
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: Demucs install failed"; exit 5 }

Write-Host "::progress 44 verifying the stem engine"
Write-Host "verifying..."
$verify = "import demucs, torch, torchaudio; from torchcodec.decoders import AudioDecoder; print('demucs', demucs.__version__, 'torch', torch.__version__)"
& $vpy -c $verify
if ($LASTEXITCODE -ne 0 -and $build.Tag -ne 'cpu') {
    Write-Host "WARNING: the engine does not import with the CUDA PyTorch; installing the CPU one - stems run on the CPU"
    $build = @{ Tag = 'cpu'; Cuda = ''; Gpu = $gpu; Reason = "the PyTorch for $gpu does not start on this computer - update the NVIDIA driver, then REINSTALL STEM ENGINE" }
    if (-not (Install-Torch $build)) { Write-Host "ERROR: PyTorch install failed"; exit 4 }
    & $vpy -c $verify
}
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: the engine does not import cleanly"; exit 6 }

Write-Host "::progress 47 downloading the htdemucs model (80 MB)"
Write-Host "downloading the htdemucs model (about 80 MB)..."
& $vpy -c "from demucs.pretrained import get_model; get_model('htdemucs'); print('model ready')"
if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: model download failed now; it will be fetched on the first separation" }

# the CUDA PyTorch stays only when the card really separates with it (kernels for this card, enough memory)
if ($build.Tag -ne 'cpu') {
    Write-Host "::progress 49 testing stem separation on the GPU"
    Write-Host "testing stem separation on $($build.Gpu)..."
    & $vpy (Join-Path $PSScriptRoot 'strukture_stems_probe.py') --gpu-test
    if ($LASTEXITCODE -ne 0) {
        Write-Host "WARNING: the GPU could not separate stems; installing the CPU PyTorch - stems run on the CPU"
        $build = @{ Tag = 'cpu'; Cuda = ''; Gpu = $gpu; Reason = "$gpu failed a test separation - REINSTALL STEM ENGINE tries again" }
        if (-not (Install-Torch $build)) { Write-Host "ERROR: PyTorch install failed"; exit 4 }
        & $vpy -c $verify
        if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: the engine does not import cleanly"; exit 6 }
    }
}
Save-StemsNote $build.Reason

# ---- lyrics engine (LYRICS panel): faster-whisper + local models the transcript worker can verify ----
Write-Host "::progress 52 installing the lyrics engine (faster-whisper)"
Write-Host "installing the lyrics engine (faster-whisper)..."
# PyAV 19 dropped av.open(metadata_errors=...), which faster-whisper 1.2.1 passes when it decodes a stem (0.52.2)
& $vpy -m pip install faster-whisper "av<19" huggingface_hub "mcp<2" --disable-pip-version-check
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: faster-whisper install failed; the LYRICS panel stays unavailable (re-run INSTALL STEM ENGINE later)"
} else {
    # an NVIDIA GPU makes large-v3 practical (≈15 s per song instead of minutes): CUDA 12 runtime libs come from pip
    $nvidia = $false
    try { $nvidia = @(Get-CimInstance Win32_VideoController -ErrorAction Stop | Where-Object { $_.Name -match 'NVIDIA' }).Count -gt 0 } catch {}
    if ($nvidia) {
        Write-Host "::progress 57 installing the CUDA runtime for the lyrics engine (900 MB)"
        Write-Host "NVIDIA GPU found - installing the CUDA runtime for the lyrics engine (about 900 MB)..."
        & $vpy -m pip install nvidia-cublas-cu12 nvidia-cudnn-cu12 --disable-pip-version-check
        if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: CUDA libraries did not install; the lyrics engine will run on the CPU" }
    }
    # the programs below take their paths as arguments: written into the program, an apostrophe in the user's name
    # would end the Python string. The worker verifies a model by its tree hash, against the sidecar $hash writes.
    $hash = "import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; from strukture_helper_worker import tree_sha256; h = tree_sha256(Path(sys.argv[2])); Path(sys.argv[2] + '.sha256').write_text(h + '\n'); print('model hash', h[:12])"
    $models = Join-Path $Root 'models'
    New-Item -ItemType Directory -Force $models | Out-Null
    # small for every machine (CPU, ~480 MB); large-v3 when a GPU can run it (~3 GB); base kept as the light fallback
    $wanted = @(@('Systran/faster-whisper-base', 'faster-whisper-base', '150 MB'), @('Systran/faster-whisper-small', 'faster-whisper-small', '480 MB'))
    if ($nvidia) { $wanted += ,@('Systran/faster-whisper-large-v3', 'faster-whisper-large-v3', '3 GB') }
    # without a GPU the distilled large-v3 (English, 1.5 GB) is the accurate choice: ~6x faster than large-v3 on a CPU
    else { $wanted += ,@('Systran/faster-distil-whisper-large-v3', 'faster-whisper-distil-large-v3', '1.5 GB') }
    foreach ($m in $wanted) {
        $repo = $m[0]; $name = $m[1]; $size = $m[2]
        $model = Join-Path $models $name
        if ((Test-Path (Join-Path $model 'model.bin')) -and (Test-Path "$model.sha256")) { Write-Host "lyrics model $name already installed"; continue }
        $pct = @{ 'faster-whisper-base' = 64; 'faster-whisper-small' = 68; 'faster-whisper-distil-large-v3' = 74; 'faster-whisper-large-v3' = 80 }[$name]
        if (-not $pct) { $pct = 88 }
        Write-Host "::progress $pct downloading the $name model ($size)"
        Write-Host "downloading the $name model (about $size)..."
        & $vpy -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id=sys.argv[1], local_dir=sys.argv[2]); print('lyrics model ready')" $repo $model
        if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: $name download failed; re-run INSTALL STEM ENGINE with network access"; continue }
        & $vpy -c $hash $PSScriptRoot $model
        if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: could not hash the $name model" }
    }
    # the acoustic aligner (wav2vec2 CTC, 360 MB): times pasted lyrics against the vocal stem word by word
    $aligner = Join-Path $models 'wav2vec2-asr-base-960h'
    if ((Test-Path (Join-Path $aligner 'model.pth')) -and (Test-Path "$aligner.sha256")) { Write-Host "aligner model already installed" }
    else {
        Write-Host "::progress 94 downloading the aligner model (360 MB)"
        Write-Host "downloading the aligner model (about 360 MB)..."
        & $vpy -c "import sys, torch, shutil; from pathlib import Path; from torchaudio.pipelines import WAV2VEC2_ASR_BASE_960H as B; B.get_model(); hub = Path(torch.hub.get_dir()) / 'checkpoints'; src = next(hub.glob('wav2vec2_fairseq_base_ls960_asr_ls960*.pth')); d = Path(sys.argv[1]); d.mkdir(parents=True, exist_ok=True); shutil.copy2(src, d / 'model.pth'); (d / 'labels.txt').write_text('\n'.join(B.get_labels()), encoding='utf-8'); print('aligner ready')" $aligner
        if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: aligner download failed; pasted lyrics keep the transcript-matched timing" }
        else {
            & $vpy -c $hash $PSScriptRoot $aligner
            if ($LASTEXITCODE -ne 0) { Write-Host "WARNING: could not hash the aligner model" }
        }
    }
}

Write-Host "::progress 100 done"
Write-Host "DONE"
exit 0
