$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
& node run.cjs --component client @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
