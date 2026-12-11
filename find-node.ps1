$ErrorActionPreference = 'SilentlyContinue'

# Find node.exe for the patch script.
# Order: NODE_EXE env var -> PATH -> DSH bundled runtime (registry, then common dirs).

function Test-NodeExe($p) {
  if ($p -and (Test-Path $p)) { return $p }
  return $null
}

$found = Test-NodeExe $env:NODE_EXE
if ($found) { Write-Output $found; exit 0 }

$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { Write-Output $cmd.Source; exit 0 }

$exe = 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'

# 1) Registry uninstall entries: any install location.
$keys = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$installs = Get-ItemProperty $keys | Where-Object { $_.DisplayName -like '*DeepSeek Harness*' -and $_.InstallLocation }
foreach ($i in $installs) {
  $p = Join-Path $i.InstallLocation $exe
  if (Test-Path $p) { Write-Output $p; exit 0 }
}

# 2) Common install directories.
$dirs = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
  (Join-Path $env:ProgramFiles 'DeepSeek Harness'),
  (Join-Path ${env:ProgramFiles(x86)} 'DeepSeek Harness'),
  'C:\DeepSeek Harness',
  'D:\DeepSeek Harness'
)
foreach ($d in $dirs) {
  $p = Join-Path $d $exe
  if (Test-Path $p) { Write-Output $p; exit 0 }
}

exit 1
