$ErrorActionPreference='Stop'
function Ensure-TDNode {
  if (Get-Command node -ErrorAction SilentlyContinue) {
    & node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'
    if ($LASTEXITCODE -eq 0) { return }
  }
  $cpu=if ($env:PROCESSOR_ARCHITEW6432) {$env:PROCESSOR_ARCHITEW6432} else {$env:PROCESSOR_ARCHITECTURE}
  $nodeArch=if ($cpu -eq 'ARM64') {'arm64'} elseif ($cpu -eq 'AMD64') {'x64'} else {throw 'This installer requires supported 64-bit Windows. Ask IT for the appropriate Node.js runtime.'}
  $nodeStore=Join-Path $env:LOCALAPPDATA 'TransportDesk\node'
  New-Item -ItemType Directory -Force -Path $nodeStore | Out-Null
  $marker=Join-Path $nodeStore 'current-version.txt'
  if (Test-Path -LiteralPath $marker) {
    $current=(Get-Content -LiteralPath $marker -Raw).Trim()
    if ($current -match ('^node-v24\.\d+\.\d+-win-'+$nodeArch+'$')) {
      $candidate=Join-Path $nodeStore ($current+'\node.exe')
      if (Test-Path -LiteralPath $candidate) {
        & $candidate -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'
        if ($LASTEXITCODE -eq 0) {$env:PATH=(Split-Path $candidate)+';'+$env:PATH; return}
      }
    }
  }
  [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
  $checks=Join-Path $nodeStore 'SHASUMS256.txt'
  Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -OutFile $checks
  $line=Get-Content -LiteralPath $checks | Where-Object { $_ -match ('node-v24\.\d+\.\d+-win-'+$nodeArch+'\.zip$') } | Select-Object -First 1
  if (-not $line) {throw 'No matching official Node.js 24 archive was found.'}
  $fields=$line -split '\s+'; $archiveName=$fields[1]
  if ($archiveName -notmatch '^node-v24\.\d+\.\d+-win-(x64|arm64)\.zip$') {throw 'Invalid Node.js archive name.'}
  $archive=Join-Path $nodeStore $archiveName
  Invoke-WebRequest -UseBasicParsing -Uri ('https://nodejs.org/dist/latest-v24.x/'+$archiveName) -OutFile $archive
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ine $fields[0]) {throw 'Node.js checksum failed. The archive was not executed.'}
  Expand-Archive -LiteralPath $archive -DestinationPath $nodeStore -Force
  $current=$archiveName -replace '\.zip$',''
  Set-Content -LiteralPath $marker -Value $current
  $env:PATH=(Join-Path $nodeStore $current)+';'+$env:PATH
}
Ensure-TDNode
