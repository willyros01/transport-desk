$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
& node uninstall-server.cjs @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
