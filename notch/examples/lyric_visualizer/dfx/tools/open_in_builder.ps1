# Closes Notch Builder (without saving), opens a .dfx in a fresh Builder and prints the load log: what each check of
# SPEC.md reads ("unable to create effect", resource loads, the Scene script's own lines, errors and warnings).
# usage: open_in_builder.ps1 <file.dfx> [seconds to wait, default 25]
param([Parameter(Mandatory = $true)][string]$Dfx, [int]$Wait = 25)
Get-Process NotchRFX -ErrorAction SilentlyContinue | Stop-Process
Start-Sleep -Seconds 3
$before = Get-Date
Start-Process $Dfx
Start-Sleep -Seconds $Wait
$p = Get-Process NotchRFX -ErrorAction SilentlyContinue
"pid=" + $p.Id + " title=" + $p.MainWindowTitle
$log = Get-ChildItem "$env:USERPROFILE\Documents\Notch\Logs\notch_log*" | Where-Object { $_.LastWriteTime -ge $before } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
"log=" + $log.FullName
Get-Content $log.FullName -Encoding UTF8 | Select-String -Pattern "Opening document|Javascript:|Document loaded|SoundStream|\.fft|Resource .* load took|unable|failed|Failed|rror|arning|Missing|missing|offline" |
  Where-Object { $_.Line -notmatch 'Ultralight|notchremote' } | ForEach-Object { $_.Line }
