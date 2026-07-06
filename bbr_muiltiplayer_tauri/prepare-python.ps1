param([switch]$IfMissing)
$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$runtime = Join-Path $root "src-tauri\resources\python-runtime"
$vigemDir = Join-Path $root "src-tauri\resources\vigembus"
$vigemExe = Join-Path $vigemDir "ViGEmBus_Setup.exe"
$pkgMarker = Join-Path $runtime "Lib\site-packages\vgamepad"

if ($IfMissing -and (Test-Path (Join-Path $runtime "python.exe")) -and (Test-Path $pkgMarker) -and (Test-Path $vigemExe)) {
  Write-Host "Bundled runtime present - nothing to do."
  exit 0
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ver = "3.14.3"
$zipUrl = "https://www.python.org/ftp/python/$ver/python-$ver-embed-amd64.zip"
$zip = Join-Path $env:TEMP "python-embed-$ver.zip"
Write-Host "Downloading embeddable Python $ver..."
Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $zip

if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
New-Item -ItemType Directory -Force $runtime | Out-Null
Expand-Archive -Path $zip -DestinationPath $runtime -Force

$pth = Get-ChildItem $runtime -Filter "python*._pth" | Select-Object -First 1
if (-not $pth) { throw "._pth file not found in embeddable package" }
Add-Content -Path $pth.FullName -Value "Lib\site-packages" -Encoding ascii

Write-Host "Installing packages into the runtime..."
py -3 -m pip install --target (Join-Path $runtime "Lib\site-packages") --no-warn-script-location `
  Flask==3.0.3 Flask-SocketIO==5.3.6 python-socketio==5.11.3 simple-websocket==1.0.0 vgamepad

New-Item -ItemType Directory -Force $vigemDir | Out-Null
Write-Host "Downloading ViGEmBus setup..."
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe" -OutFile $vigemExe

Write-Host "Done - bundled runtime ready."
