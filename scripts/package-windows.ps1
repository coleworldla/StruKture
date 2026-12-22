# StruKture — build the desktop UI, the native app and the Windows installer.
#
#   powershell -ExecutionPolicy Bypass -File scripts\package-windows.ps1 [-Version 0.3.0] [-BuildDir cpp\build-redesign] [-SkipBuild]
#
# Output: dist\installer\StruKture-Setup-<version>.exe (Inno Setup 6 must be installed:
# winget install JRSoftware.InnoSetup).
param(
    [string]$Version = "",
    [string]$Build = "",
    [string]$BuildDir = "cpp\build-redesign",
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

# the version and build number the app is compiled with (About StruKture, Settings, VERSIONINFO):
# both go to CMake on every configure, since a CACHE default only counts on a build tree's first configure
$mv = Select-String -Path "cpp\juce_app\CMakeLists.txt" -Pattern 'set\(STRUKTURE_APP_VERSION "([0-9.]+)"' | Select-Object -First 1
$mb = Select-String -Path "cpp\juce_app\CMakeLists.txt" -Pattern 'set\(STRUKTURE_APP_BUILD_VERSION "([0-9]+)"' | Select-Object -First 1
if (-not $mv -or -not $mb) { throw "could not read STRUKTURE_APP_VERSION / STRUKTURE_APP_BUILD_VERSION from cpp/juce_app/CMakeLists.txt" }
$fileVersion = $mv.Matches[0].Groups[1].Value
$fileBuild   = [int]$mb.Matches[0].Groups[1].Value
if (-not $Version) { $Version = $fileVersion }
# a build for a version the file does not carry yet is the next release: release.ps1 will stamp build + 1
if (-not $Build) { $Build = if ($Version -ne $fileVersion) { $fileBuild + 1 } else { $fileBuild } }
Write-Host "== StruKture $Version (build $Build) =="

$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) { $node = (Get-Command node).Source }
$cmake = "C:\Program Files\CMake\bin\cmake.exe"
if (-not (Test-Path $cmake)) { $cmake = (Get-Command cmake).Source }
$iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $iscc)) { $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" }
if (-not (Test-Path $iscc)) { throw "Inno Setup 6 not found (winget install JRSoftware.InnoSetup)" }

if (-not $SkipBuild) {
    Write-Host "-- building the desktop UI (vite)"
    Push-Location frontend
    & $node "node_modules\vite\bin\vite.js" build
    if ($LASTEXITCODE -ne 0) { throw "vite build failed" }
    # WEB REMOTE [0.44.0]: the phone page, its own bundle (dist\remote), after the desktop one (which empties dist)
    & $node "node_modules\vite\bin\vite.js" build --config vite.remote.config.ts
    if ($LASTEXITCODE -ne 0) { throw "vite build (phone page) failed" }
    Pop-Location

    # STRUKTURE_BUNDLE_MODELS=OFF on both configures: the trained weights never go into an installer,
    # even when this build folder cached it ON.
    if (-not (Test-Path "$BuildDir\CMakeCache.txt")) {
        Write-Host "-- configuring $BuildDir"
        & $cmake -S cpp -B $BuildDir -DCMAKE_BUILD_TYPE=Release -DBUILD_JUCE_APP=ON -DBUILD_TD_PLUGIN=OFF `
            -DSTRUKTURE_ENABLE_TORCH_ANALYZER=OFF -DSTRUKTURE_ENABLE_ONNX_RUNTIME=OFF -DSTRUKTURE_BUNDLE_MODELS=OFF "-DSTRUKTURE_APP_VERSION=$Version" "-DSTRUKTURE_APP_BUILD_VERSION=$Build"
        if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }
    } else {
        & $cmake -S cpp -B $BuildDir -DSTRUKTURE_BUNDLE_MODELS=OFF "-DSTRUKTURE_APP_VERSION=$Version" "-DSTRUKTURE_APP_BUILD_VERSION=$Build" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }
    }
    Write-Host "-- building StruKtureApp (Release)"
    & $cmake --build $BuildDir --target StruKtureApp --config Release -j 8
    if ($LASTEXITCODE -ne 0) { throw "native build failed" }
}

$release = Join-Path $repo "$BuildDir\juce_app\StruKtureApp_artefacts\Release"
if (-not (Test-Path "$release\StruKture.exe")) { throw "built app not found in $release" }
# always layer the freshest UI bundle over the build output
& $cmake "-DSTRUKTURE_FRONTEND_DIST=$repo\frontend\dist" "-DSTRUKTURE_UI_OUT=$release\UI" -P cpp\juce_app\cmake\CopyFrontendDist.cmake
if ($LASTEXITCODE -ne 0) { throw "copying the desktop UI into the app failed" }

$out = Join-Path $repo "dist\installer"
New-Item -ItemType Directory -Force $out | Out-Null
Write-Host "-- compiling the installer"
& $iscc "/DAppVersion=$Version" "/DSourceDir=$release" "/DOutputDir=$out" "installer\windows\StruKture.iss"
if ($LASTEXITCODE -ne 0) { throw "ISCC failed" }
$setup = Join-Path $out "StruKture-Setup-$Version.exe"
$size = [math]::Round((Get-Item $setup).Length / 1MB, 1)
Write-Host "== installer: $setup ($size MB)"
