$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
. "$PSScriptRoot/bootstrap-node.ps1"
if (-not (Test-Path -LiteralPath 'server/node_modules/imapflow/package.json')) {
  & npm.cmd --prefix server ci --prefer-offline --no-fund
  if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
}
if (-not (Test-Path -LiteralPath 'shared/node_modules/reflect-metadata/package.json')) {
  & npm.cmd --prefix shared ci --prefer-offline --no-fund
  if ($LASTEXITCODE -ne 0) { throw "Certificate dependency installation failed." }
}
& node setup.cjs --wizard @args
if ($LASTEXITCODE -ne 0) { throw "TLS setup failed. Review the certificate error above." }
& node run.cjs
