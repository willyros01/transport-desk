$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
& node install-service.cjs @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
