param([Parameter(Mandatory=$true)][ValidateSet('server','client','simulator','owner')][string]$Component)
$ErrorActionPreference='Stop'
$name='TD-'+$Component.Substring(0,1).ToUpper()+$Component.Substring(1)
$nsi=@(Get-ChildItem 'src-tauri/target/release/nsis' -Recurse -Filter 'installer.nsi')
if($nsi.Count -lt 1 -or !(Select-String -LiteralPath $nsi[0].FullName -Pattern 'NSIS_HOOK_PREFINISHPAGE' -SimpleMatch -Quiet)){throw "Installer for $name lacks the hook that stops the Finish page rewriting the desktop shortcut"}
Write-Host "PASS: $name installer has no second (Finish page) desktop shortcut write"
$installer=@(Get-ChildItem "release-stage/$Component" -Filter '*.exe')
if($installer.Count -ne 1){throw "Expected one installer for $name"}
$p=Start-Process -FilePath $installer[0].FullName -ArgumentList '/S' -Wait -PassThru
if($p.ExitCode -ne 0){throw "Installer failed: $($p.ExitCode)"}
$desktop=[Environment]::GetFolderPath('DesktopDirectory')
$link=Join-Path $desktop "$name.lnk"
if(!(Test-Path -LiteralPath $link)){throw "Missing desktop shortcut: $link"}
$wsh=New-Object -ComObject WScript.Shell
$s=$wsh.CreateShortcut($link)
if(!$s.TargetPath -or !(Test-Path -LiteralPath $s.TargetPath -PathType Leaf)){throw "Broken shortcut: $link"}
if([IO.Path]::GetFileName($s.TargetPath) -ne "$name.exe"){throw "Incorrect shortcut target: $($s.TargetPath)"}
if($s.WorkingDirectory -ne [IO.Path]::GetDirectoryName($s.TargetPath)){throw "Wrong working directory"}
$payload=Join-Path $s.WorkingDirectory 'payload'
$node=Join-Path $payload 'runtime/x64/node.exe'
$result = & $node (Join-Path $PSScriptRoot 'inspect-installed.cjs') (Join-Path $payload 'control.cjs')
if($LASTEXITCODE -ne 0 -or ($result | ConvertFrom-Json).component -ne $Component){throw "Installed runtime check failed"}
Start-Process -FilePath $link
Start-Sleep -Seconds 8
$app=@(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $s.TargetPath})
if(!$app){throw "Application did not stay running after shortcut launch"}
$app | Stop-Process
Write-Host "PASS: $name installed, shortcut target and launch verified"

$destination=Join-Path $env:RUNNER_TEMP "td-installed/$Component"
New-Item -ItemType Directory -Path (Split-Path $destination) -Force | Out-Null
Copy-Item -LiteralPath $payload -Destination $destination -Recurse -Force
