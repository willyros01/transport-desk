$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
. '../td-client-server/bootstrap-node.ps1'
& node issuer.cjs
if ($LASTEXITCODE -ne 0) { throw 'Owner operation failed. Review the message above.' }
