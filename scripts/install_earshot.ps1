# StruKture - EARSHOT installer (Windows)
#
# Adds earshot (https://github.com/Leonxlnx/earshot, MIT) to the stem engine's private Python environment, so a
# model connected through Settings > MCP can hear songs, stems and audio files (strukture_earshot.py). Run by the
# app (Settings > MCP > INSTALL EARSHOT) or by hand:
#   powershell -ExecutionPolicy Bypass -File install_earshot.ps1 [-Root <stem engine folder>]
#
# Needs the stem engine (Settings > MODELS > INSTALL STEM ENGINE). Downloads about 300 MB of packages, then the two
# models earshot listens with (CLAP and an AudioSet tagger, about 1.1 GB) into <Root>\earshot. After that earshot
# runs offline: nothing is downloaded or uploaded while a model listens.
param(
    [string]$Root = "$env:LOCALAPPDATA\StruKture\stem-engine"
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
# earshot 0.4.0 - strukture_earshot.py pins the same commit
$Commit = '591fa3e028032e6dce56620a20e932e35667e8d8'
$Archive = 'https://github.com/Leonxlnx/earshot/archive/' + $Commit + '.zip'

Write-Host "== StruKture EARSHOT =="
Write-Host "target: $Root"
$vpy = Join-Path $Root 'Scripts\python.exe'
if (-not (Test-Path $vpy)) {
    Write-Host "ERROR: the stem engine is not installed - Settings > MODELS > INSTALL STEM ENGINE first, then INSTALL EARSHOT"
    exit 2
}

Write-Host "::progress 3 installing earshot 0.4.0 and its packages (about 300 MB)"
Write-Host "installing earshot 0.4.0 ($Commit)..."
& $vpy -m pip install "earshot @ $Archive" --disable-pip-version-check
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: earshot install failed"; exit 3 }

Write-Host "::progress 40 verifying earshot"
Write-Host "verifying..."
& $vpy -c "import earshot, soundfile, soxr, librosa, transformers; print('earshot', earshot.__version__)"
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: earshot does not import cleanly"; exit 4 }

# the models go beside the stem engine; an offline flag left in this environment would refuse the download
$env:EARSHOT_HOME = Join-Path $Root 'earshot'
foreach ($flag in @('EARSHOT_OFFLINE', 'HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE')) { Remove-Item "Env:$flag" -ErrorAction SilentlyContinue }
Write-Host "::progress 45 downloading the listening models (about 1.1 GB)"
Write-Host "downloading the CLAP and AudioSet models (about 1.1 GB) into $env:EARSHOT_HOME..."
& $vpy -m earshot doctor --fetch

Write-Host "::progress 96 checking the models"
$probe = Join-Path $PSScriptRoot 'strukture_earshot.py'
$line = & $vpy $probe --probe
Write-Host $line
$ready = $false
try { $ready = [bool](($line | Select-Object -Last 1 | ConvertFrom-Json).models) } catch {}
if (-not $ready) {
    Write-Host "ERROR: the models are not complete in $env:EARSHOT_HOME - run INSTALL EARSHOT again with network access"
    exit 5
}

# load both models once, offline, as a listen will: a torch / transformers mismatch shows here, not at the first listen
Write-Host "::progress 97 loading the models once (20 to 60 s)"
$env:EARSHOT_OFFLINE = '1'
& $vpy -c "from earshot.models import clap, ast; clap.get(); ast.get(); print('models load')"
if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: the models do not load in this Python (see the lines above) - REINSTALL STEM ENGINE, then INSTALL EARSHOT"; exit 6 }

Write-Host "::progress 100 done"
Write-Host "DONE"
exit 0
