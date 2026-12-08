$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
if ((Test-Path COMPONENT) -and -not $env:TD_RUNTIME_DIR) { $env:TD_RUNTIME_DIR = Join-Path $HOME ".transportdesk-client" }
& node setup.cjs --wizard @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node run.cjs --component client
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
