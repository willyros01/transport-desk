param(
  [Parameter(Mandatory=$true)][ValidateSet('install','start','stop','status','uninstall','prepare-upgrade')][string]$Action,
  [ValidateSet('server','client')][string]$Component='server',
  [string]$RuntimeRoot,
  [string]$ConfigFile
)
$ErrorActionPreference='Stop'
$taskName='Cuberoot-TD-' + (Get-Culture).TextInfo.ToTitleCase($Component)
if ($Action -eq 'prepare-upgrade') {
  $existing=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) {
    $currentUser=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $expected='--runtime "' + $RuntimeRoot + '"'
    if ($existing.Principal.UserId -ine $currentUser -or -not ($existing.Actions | Where-Object { $_.Arguments.Contains($expected) })) { throw 'Existing background task belongs to another runtime or account. It was not replaced.' }
    Stop-ScheduledTask -TaskName $taskName
  }
} elseif ($Action -eq 'install') {
  if (-not $ConfigFile) { throw 'A protected service configuration file is required.' }
  $cfg=Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json
  if (-not (Test-Path -LiteralPath $cfg.node) -or -not (Test-Path -LiteralPath $cfg.runner)) { throw 'The Node.js executable or installed runner is missing.' }
  $currentUser=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  Write-Host 'Windows requires the worker account credential to run the task when nobody is logged in. The password is stored by Windows Task Scheduler, not Transport Desk.'
  $credential=Get-Credential -UserName $currentUser -Message 'Transport Desk unattended worker account'
  if ($credential.UserName -ine $currentUser) { throw 'Install under the intended worker account and use that same account so its protected credentials remain accessible.' }
  $argument='"' + $cfg.runner + '" --component ' + $Component + ' --runtime "' + $cfg.root + '"'
  $taskAction=New-ScheduledTaskAction -Execute $cfg.node -Argument $argument -WorkingDirectory $cfg.application
  $trigger=New-ScheduledTaskTrigger -AtStartup
  $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  $password=$credential.GetNetworkCredential().Password
  try { Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $trigger -Settings $settings -User $currentUser -Password $password -RunLevel Limited -Force | Out-Null }
  finally { $password=$null; $credential=$null }
  Start-ScheduledTask -TaskName $taskName
  Write-Host 'Installed and started an unattended Windows scheduled task.'
} elseif ($Action -eq 'uninstall') {
  $existing=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
  Write-Host 'Background task removed. Application data was retained.'
} elseif ($Action -eq 'start') { Start-ScheduledTask -TaskName $taskName }
elseif ($Action -eq 'stop') { Stop-ScheduledTask -TaskName $taskName }
else { Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State; Get-ScheduledTaskInfo -TaskName $taskName | Select-Object LastRunTime,LastTaskResult }
