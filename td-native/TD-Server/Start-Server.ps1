$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
& node setup.cjs --wizard @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node run.cjs --component server
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
