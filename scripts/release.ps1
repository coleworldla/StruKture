# StruKture — cut a GitHub release.
#
# Bumps the app version, builds the Windows installer, commits, tags, pushes and
# publishes the GitHub release with the installer attached. One command.
#
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 0.11.9 -NotesFile notes.md
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 0.11.9 -Message "feat(x): ... (0.11.9)" -NotesFile notes.md
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 0.11.9 -NotesFile notes.md -DryRun
#
# -Message  commits every pending change together with the version bump (the repo's
#           pattern: the feature and its bump land in one commit). Leave it out when
#           the work is already committed and the tree is clean.
# -DryRun   preflight + print the plan. Writes nothing, pushes nothing.
#
# Needs: gh (logged in), Inno Setup 6, and whatever scripts\package-windows.ps1 needs.
param(
    [Parameter(Mandatory=$true)][string]$Version,
    [string]$Message = "",
    [string]$Notes = "",
    [string]$NotesFile = "",
    [string]$TagMessage = "",
    [string]$BuildDir = "cpp\build-redesign",
    [switch]$SkipBuild,
    [switch]$Draft,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

# git and gh are run through this so PowerShell 5.1 does not turn their stderr
# into a terminating NativeCommandError.
function Invoke-Native {
    param([string]$File, [string[]]$Arguments, [switch]$AllowFailure)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $out = & $File @Arguments 2>&1 | ForEach-Object { $_.ToString() }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if (-not $AllowFailure -and $code -ne 0) {
        throw "$File $($Arguments -join ' ') failed ($code):`n$($out -join "`n")"
    }
    return [pscustomobject]@{ Code = $code; Output = @($out) }
}
function Step($text) { Write-Host "-- $text" }

$tag       = "v$Version"
$cmakeFile = "cpp\juce_app\CMakeLists.txt"
# the user guide's intro names the release it covers ("through StruKture x.y.z"): every release sets it (Cole, 2026-11-12)
$guideFile = "docs\USER_GUIDE.md"
$guideRule = 'through StruKture [0-9]+\.[0-9]+\.[0-9]+'
$setup     = Join-Path $repo "dist\installer\StruKture-Setup-$Version.exe"

# ------------------------------------------------------------------ preflight
Write-Host "== StruKture release $Version =="

if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw "-Version must be numeric x.y.z (got '$Version')" }

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw "gh not found on PATH (winget install GitHub.cli)" }
$auth = Invoke-Native gh @('auth','status') -AllowFailure
if ($auth.Code -ne 0) { throw "gh is not logged in - run: gh auth login`n$($auth.Output -join "`n")" }
$account = (Invoke-Native gh @('api','user','-q','.login')).Output[0]
$nwo     = (Invoke-Native gh @('repo','view','--json','nameWithOwner','-q','.nameWithOwner')).Output[0]

$branch = (Invoke-Native git @('rev-parse','--abbrev-ref','HEAD')).Output[0]
if ($branch -ne 'main') { Write-Warning "releasing from '$branch', not main" }

if ((Invoke-Native git @('rev-parse','-q','--verify',"refs/tags/$tag") -AllowFailure).Code -eq 0) {
    throw "tag $tag already exists locally"
}
if (((Invoke-Native git @('ls-remote','--tags','origin',$tag)).Output -join '').Trim()) {
    throw "tag $tag already exists on origin"
}
if ((Invoke-Native gh @('release','view',$tag) -AllowFailure).Code -eq 0) {
    throw "release $tag is already published"
}

$dirty = @((Invoke-Native git @('status','--porcelain')).Output | Where-Object { $_ })
if ($dirty.Count -gt 0 -and -not $Message) {
    throw ("the tree has uncommitted changes - commit them first, or pass -Message to commit them with the version bump:`n  " + ($dirty -join "`n  "))
}

$cmakeText      = [System.IO.File]::ReadAllText((Join-Path $repo $cmakeFile), [System.Text.Encoding]::UTF8)
$currentVersion = ([regex]::Match($cmakeText, 'set\(STRUKTURE_APP_VERSION "([0-9.]+)"')).Groups[1].Value
$currentBuild   = ([regex]::Match($cmakeText, 'set\(STRUKTURE_APP_BUILD_VERSION "([0-9]+)"')).Groups[1].Value
if (-not $currentVersion -or -not $currentBuild) { throw "could not read the version out of $cmakeFile" }
$nextBuild = [int]$currentBuild + 1   # monotonic per release, even when the version string is already set

$guideText = [System.IO.File]::ReadAllText((Join-Path $repo $guideFile), [System.Text.Encoding]::UTF8)
$guideHit  = [regex]::Match($guideText, $guideRule)
if (-not $guideHit.Success) { throw "could not find the version in $guideFile's intro ('through StruKture x.y.z')" }
$guideVersion = $guideHit.Value -replace '^through StruKture ', ''

# ESSENTIA: Essentia is AGPL-3.0. A StruKture built with it (STRUKTURE_ENABLE_ESSENTIA, ON by default) given to
# anyone must come with its source under the AGPL-3.0. A private repo's releases reach its collaborators only, so
# that is a warning; a public repo must carry the AGPL as LICENSE first.
$essentiaOn = $cmakeText -match 'option\(STRUKTURE_ENABLE_ESSENTIA "[^"]*" ON\)'
$cacheFile = Join-Path $repo "$BuildDir\CMakeCache.txt"
if (Test-Path $cacheFile) {
    $cacheHit = [regex]::Match([System.IO.File]::ReadAllText($cacheFile), 'STRUKTURE_ENABLE_ESSENTIA:BOOL=(\w+)')
    if ($cacheHit.Success) { $essentiaOn = $cacheHit.Groups[1].Value -match '^(ON|TRUE|YES|1)$' }
}
if ($essentiaOn) {
    $licenseFile = Join-Path $repo 'LICENSE'
    $agpl = (Test-Path $licenseFile) -and ([System.IO.File]::ReadAllText($licenseFile) -match 'GNU AFFERO GENERAL PUBLIC LICENSE')
    $visibility = "$((Invoke-Native gh @('repo','view',$nwo,'--json','visibility','-q','.visibility') -AllowFailure).Output | Select-Object -First 1)"
    if (-not $visibility) { throw "could not read whether $nwo is public or private (gh repo view)" }
    if ($visibility -eq 'PUBLIC' -and -not $agpl) {
        throw ("this build includes Essentia (AGPL-3.0) and $nwo is public, so its releases reach everyone:`n" +
               "LICENSE must be the AGPL-3.0 first - or build without it (cmake -DSTRUKTURE_ENABLE_ESSENTIA=OFF).")
    }
    if ($visibility -eq 'PUBLIC') {
        Write-Host "  essentia   in the build - LICENSE is the AGPL-3.0 and $nwo is public"
    } else {
        Write-Warning ("this build includes Essentia (AGPL-3.0): $nwo is $visibility, so this release reaches its collaborators only. " +
                       "Give the installer to anyone else and the AGPL-3.0 asks for StruKture's source to go with it.")
        Write-Host "  essentia   in the build - $nwo is $($visibility.ToLower()): its collaborators only"
    }
}

if ($NotesFile) {
    if (-not (Test-Path $NotesFile)) { throw "-NotesFile not found: $NotesFile" }
    $body = [System.IO.File]::ReadAllText((Resolve-Path $NotesFile).Path, [System.Text.Encoding]::UTF8)
} elseif ($Notes) {
    $body = $Notes
} elseif ($Message) {
    $body = "StruKture $Version`n`n$Message"
} else {
    $body = "StruKture $Version"
}
# every release's notes end with the live-show notice [0.62.0], read from its one copy (UTF-8: it has an em dash)
$noticeFile = Join-Path $repo 'docs\LIVE_SHOW_NOTICE.md'
if (-not (Test-Path $noticeFile)) { throw "docs\LIVE_SHOW_NOTICE.md is missing - every release's notes end with it" }
$notice = [System.IO.File]::ReadAllText($noticeFile, [System.Text.Encoding]::UTF8).Trim()
$body = $body.TrimEnd()
$body += "`n`n---`n`n" + $notice
if (-not $TagMessage) { $TagMessage = "StruKture $Version" }

Write-Host ""
Write-Host "  account    $account"
Write-Host "  repo       $nwo"
Write-Host "  branch     $branch"
Write-Host "  version    $currentVersion -> $Version   (build $currentBuild -> $nextBuild)"
Write-Host "  guide      intro $guideVersion -> $Version   ($guideFile)"
Write-Host "  tag        $tag   ($TagMessage)"
Write-Host "  installer  $setup"
if ($Message) {
    Write-Host "  commit     $Message"
    foreach ($line in $dirty) { Write-Host "             $line" }
} else {
    Write-Host "  commit     none - tagging $((Invoke-Native git @('rev-parse','--short','HEAD')).Output[0]) as it stands"
}
Write-Host "  notes      $(($body -split "`n")[0])"
Write-Host "  notes end  $(($body -split "`n")[-1])"
Write-Host ""

if ($DryRun) { Write-Host "== dry run - nothing changed =="; exit 0 }

# ------------------------------------------------------------------ bump
Step "setting $cmakeFile to $Version (build $nextBuild)"
$cmakeText = $cmakeText -replace 'set\(STRUKTURE_APP_VERSION "[0-9.]+"',      "set(STRUKTURE_APP_VERSION `"$Version`""
$cmakeText = $cmakeText -replace 'set\(STRUKTURE_APP_BUILD_VERSION "[0-9]+"', "set(STRUKTURE_APP_BUILD_VERSION `"$nextBuild`""
[System.IO.File]::WriteAllText((Join-Path $repo $cmakeFile), $cmakeText, (New-Object System.Text.UTF8Encoding($false)))
# before the build: the app's USER GUIDE panel is built from the guide
Step "setting $guideFile's intro to $Version"
$guideText = (New-Object System.Text.RegularExpressions.Regex($guideRule)).Replace($guideText, "through StruKture $Version", 1)
[System.IO.File]::WriteAllText((Join-Path $repo $guideFile), $guideText, (New-Object System.Text.UTF8Encoding($false)))

# ------------------------------------------------------------------ build
if ($SkipBuild) {
    Step "skipping the build - reusing $setup"
} else {
    Step "building the installer (a few minutes)"
    $here = Get-Location
    & powershell -ExecutionPolicy Bypass -File (Join-Path $repo "scripts\package-windows.ps1") -Version $Version -BuildDir $BuildDir
    $buildCode = $LASTEXITCODE
    Set-Location $here
    if ($buildCode -ne 0) { throw "scripts\package-windows.ps1 failed ($buildCode) - nothing was committed, tagged or pushed" }
}
if (-not (Test-Path $setup)) { throw "installer not found: $setup" }
Step "installer ready ($([math]::Round((Get-Item $setup).Length / 1MB, 1)) MB)"

# ------------------------------------------------------------------ commit, tag, push
if ($Message) {
    Step "committing"
    Invoke-Native git @('add','-A') | Out-Null
    Invoke-Native git @('commit','-m',$Message) | Out-Null
} elseif (@((Invoke-Native git @('status','--porcelain')).Output | Where-Object { $_ }).Count -gt 0) {
    Step "committing the version bump"
    Invoke-Native git @('add',$cmakeFile,$guideFile) | Out-Null
    Invoke-Native git @('commit','-m',"chore(release): $Version") | Out-Null
}

Step "tagging $tag"
Invoke-Native git @('tag','-a',$tag,'-m',$TagMessage) | Out-Null

Step "pushing $branch and $tag"
Invoke-Native git @('push','origin',"HEAD:$branch") | Out-Null
Invoke-Native git @('push','origin',"refs/tags/$tag") | Out-Null

# ------------------------------------------------------------------ publish
$notesPath = Join-Path $env:TEMP "strukture-release-$Version.md"
[System.IO.File]::WriteAllText($notesPath, $body, (New-Object System.Text.UTF8Encoding($false)))
$ghArgs = @('release','create',$tag,'--title',"StruKture $Version",'--notes-file',$notesPath,$setup)
if ($Draft) { $ghArgs += '--draft' }
Step "publishing the release"
$created = Invoke-Native gh $ghArgs
Remove-Item $notesPath -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "== published =="
foreach ($line in $created.Output) { Write-Host "   $line" }
$assets = (Invoke-Native gh @('release','view',$tag,'--json','assets','-q','.assets[].name') -AllowFailure).Output
foreach ($a in $assets) { Write-Host "   asset: $a" }
