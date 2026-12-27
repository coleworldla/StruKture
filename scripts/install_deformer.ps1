# StruKture - DeFormer installer (Windows)
#
# Adds DeFormer (https://github.com/facebookresearch/DeFormer, Meta, CC BY-NC 4.0: non-commercial use) to the stem
# engine as a second way to make stems. Run by the app (Settings > MODELS > INSTALL DEFORMER) or by hand:
#   powershell -ExecutionPolicy Bypass -File install_deformer.ps1 [-Root <stem engine folder>]
#
# Needs the stem engine (Settings > MODELS > INSTALL STEM ENGINE), whose Python and PyTorch it runs on: no package is
# installed or changed. Downloads DeFormer's code and its two models (about 800 MB) from Meta's own pages into
# <Root>\deformer (strukture_deformer.py --install). After that it runs offline.
param(
    [string]$Root = "$env:LOCALAPPDATA\StruKture\stem-engine"
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

Write-Host "== StruKture DeFormer =="
Write-Host "target: $Root"
$vpy = Join-Path $Root 'Scripts\python.exe'
if (-not (Test-Path $vpy)) {
    Write-Host "ERROR: the stem engine is not installed - Settings > MODELS > INSTALL STEM ENGINE first, then INSTALL DEFORMER"
    exit 2
}
& $vpy -X utf8 (Join-Path $PSScriptRoot 'strukture_deformer.py') --install --home (Join-Path $Root 'deformer')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "DONE"
exit 0
