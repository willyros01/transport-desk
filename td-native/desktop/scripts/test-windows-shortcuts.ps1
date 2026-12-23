# Windows shortcut checks for all four Transport Desk installers on one PC.
#  A1 install through every installer page, including Finish (not silent)
#  A2 check the Start-menu shortcut as well as the desktop one
#  A3 all four components side by side: each shortcut opens its own window
#  A4 optional: install the previous version first, then upgrade over it
param(
  [Parameter(Mandatory=$true)][string]$Installers,   # folder holding the four new TD-*-setup.exe files (searched recursively)
  [string]$Previous = '',                             # folder holding the previous version's four installers (A4)
  [Parameter(Mandatory=$true)][string]$Version,
  [string]$PreviousVersion = '',                      # 0.5.7.6: previous version with the same prefix (0.5.7.5 under 0.5.7.6): only check it is installed
  [string]$WindowTitle = ''                            # trial on an older build: the window title every component used then
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$roles = 'Server','Client','Simulator','Owner'
$UIA = [Windows.Automation.AutomationElement]
function Pass($text) { Write-Host "PASS: $text" }
function Find-Installer($folder, $role) {
  $all = @(Get-ChildItem -LiteralPath $folder -Recurse -Filter "TD-$($role)_*-setup.exe")
  if ($all.Count -ne 1) { throw "Expected one TD-$role installer in $folder, found $($all.Count)" }
  return $all[0].FullName
}
function Installed-Entry($role) {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -eq "TD-$role" } | Select-Object -First 1
}
function Remove-Component($role) {
  Get-Process -Name "TD-$role" -ErrorAction SilentlyContinue | Stop-Process -Force
  $entry = Installed-Entry $role
  if ($entry) {
    $dir = $entry.InstallLocation; if (!$dir) { $dir = Split-Path ($entry.UninstallString.Trim('"')) }
    $dir = $dir.Trim('"')
    $p = Start-Process -FilePath (Join-Path $dir 'uninstall.exe') -ArgumentList '/S', "_?=$dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "Uninstall of TD-$role failed: $($p.ExitCode)" }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
  $desktop = [Environment]::GetFolderPath('DesktopDirectory')
  Remove-Item -LiteralPath (Join-Path $desktop "TD-$role.lnk") -Force -ErrorAction SilentlyContinue
}
function Install-Silent($exe) {
  $p = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "Silent install failed: $exe ($($p.ExitCode))" }
}
# Drive the installer the way a person does: press Next / Install / Finish on each page until it closes.
function Install-Interactive($exe, $role) {
  $p = Start-Process -FilePath $exe -PassThru
  $pages = New-Object System.Collections.Generic.List[string]
  $tick = 0; $miss = 0; $shell = New-Object -ComObject WScript.Shell
  $deadline = (Get-Date).AddMinutes(4)
  while (!$p.HasExited) {
    if ((Get-Date) -gt $deadline) { $p | Stop-Process -Force; throw "TD-$role installer did not finish. Pages seen: $($pages -join ' > ')" }
    Start-Sleep -Milliseconds 700
    # The installer window may belong to a helper process, so find it by its title, not by process number.
    $all = $UIA::RootElement.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)
    $windows = @($all | Where-Object { $_.Current.Name -match "TD-$role" -or $_.Current.ProcessId -eq $p.Id })
    $tick++
    if (!$windows -and ($tick % 15 -eq 1)) {
      $titles = (Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { "$($_.Name)[$($_.Id)]: $($_.MainWindowTitle)" }) -join ' | '
      Write-Host "Waiting for the TD-$role installer window (installer process $($p.Id)). Automation sees: $(($all | ForEach-Object { $_.Current.Name }) -join ' | '). Windows with titles: $titles"
    }
    foreach ($window in $windows) {
      $buttonCond = New-Object Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
      $buttons = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $buttonCond)
      foreach ($wanted in '^&?Install$', '^&?Next', '^&?Finish$', '^&?Yes$', '^&?OK$') {
        $hit = $null
        foreach ($b in $buttons) { if ($b.Current.Name -match $wanted -and $b.Current.IsEnabled -and !$b.Current.IsOffscreen) { $hit = $b; break } }
        if ($hit) {
          $pages.Add($hit.Current.Name) | Out-Null
          try { $hit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {}
          break
        }
      }
      if (!$hit) {
        $miss++
        if ($miss % 10 -eq 1 -and $buttons.Count) { Write-Host "Installer window '$($window.Current.Name)' buttons: $(($buttons | ForEach-Object { "'$($_.Current.Name)' enabled=$($_.Current.IsEnabled) offscreen=$($_.Current.IsOffscreen)" }) -join '; ')" }
        # Fallback the way a person uses the keyboard: Enter presses the page's default button (Next, Install, Finish).
        # Upgrades run the old version's uninstaller in its own window and process: activate the window that is showing.
        if ($miss % 4 -eq 0) {
          if ($shell.AppActivate($window.Current.ProcessId) -or $shell.AppActivate($window.Current.Name)) { Start-Sleep -Milliseconds 300; $shell.SendKeys('{ENTER}'); $pages.Add('Enter') | Out-Null }
          elseif ($miss % 20 -eq 0) { Write-Host "Could not bring '$($window.Current.Name)' (process $($window.Current.ProcessId)) to the front." }
        }
      }
    }
  }
  if ($p.ExitCode -ne 0) { throw "TD-$role installer ended with code $($p.ExitCode). Pages: $($pages -join ' > ')" }
  # Proof the Finish page was used: its "Run TD-<Role>" option (ticked by default) starts the app after Finish.
  $ran = $false; for ($i = 0; $i -lt 20 -and !$ran; $i++) { Start-Sleep -Milliseconds 500; $ran = [bool](Get-Process -Name "TD-$role" -ErrorAction SilentlyContinue) }
  if (!($pages -match 'Finish') -and !$ran) { throw "TD-$role installer closed without its Finish page being used. Pages: $($pages -join ' > ')" }
  Get-Process -Name "TD-$role" -ErrorAction SilentlyContinue | Stop-Process -Force
  $how = if ($pages -match 'Finish') { $pages -join ' > ' } else { "$($pages.Count) pages with the Enter key; the Finish page started the app" }
  Pass "TD-$role installed through every page, including Finish ($how)"
}
function Check-Link($link, $role, $where) {
  if (!(Test-Path -LiteralPath $link)) { throw "Missing $where shortcut for TD-$role" }
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
  if (!$s.TargetPath -or !(Test-Path -LiteralPath $s.TargetPath -PathType Leaf)) { throw "$where shortcut for TD-$role points to nothing: '$($s.TargetPath)'" }
  if ([IO.Path]::GetFileName($s.TargetPath) -ne "TD-$role.exe") { throw "$where shortcut for TD-$role points to the wrong program: $($s.TargetPath)" }
  if ($s.WorkingDirectory -and $s.WorkingDirectory -ne [IO.Path]::GetDirectoryName($s.TargetPath)) { throw "$where shortcut for TD-$role has the wrong start folder: $($s.WorkingDirectory)" }
  $fileVersion = (Get-Item -LiteralPath $s.TargetPath).VersionInfo.ProductVersion
  if ($fileVersion -notlike "$Version*") { throw "$where shortcut for TD-$role opens version $fileVersion, not $Version" }
  return $s.TargetPath
}
function Start-Link($role) {
  $programs = [Environment]::GetFolderPath('Programs')
  $all = @(Get-ChildItem -LiteralPath $programs -Recurse -Filter "TD-$role.lnk")
  if ($all.Count -ne 1) { throw "Expected one Start-menu shortcut for TD-$role, found $($all.Count)" }
  return $all[0].FullName
}
function Check-Opens($link, $target, $role, $where) {
  Get-Process -Name "TD-$role" -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Process -FilePath $link
  $title = if ($WindowTitle) { $WindowTitle } else { "TD $role" }
  $found = $null
  for ($i = 0; $i -lt 40 -and !$found; $i++) {
    Start-Sleep -Milliseconds 500
    $found = Get-Process -Name "TD-$role" -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target -and $_.MainWindowTitle -eq $title } | Select-Object -First 1
  }
  if (!$found) {
    $seen = (Get-Process -Name 'TD-*' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name) '$($_.MainWindowTitle)' $($_.Path)" }) -join '; '
    throw "$where shortcut for TD-$role did not open the '$title' window. Running: $seen"
  }
  Start-Sleep -Seconds 4
  if ($found.HasExited) { throw "TD-$role closed by itself after opening from the $where shortcut" }
  $found | Stop-Process -Force
  Pass "$where shortcut opens TD-$role.exe ($Version) and its '$title' window stays open"
}

foreach ($role in $roles) { Remove-Component $role }
if ($Previous) {
  foreach ($role in $roles) { Install-Silent (Find-Installer $Previous $role) }
  foreach ($role in $roles) {
    $old = (Installed-Entry $role).DisplayVersion
    if ($PreviousVersion) { if (!$old -or $old -notlike "$PreviousVersion*") { throw "Previous version of TD-$role was not installed (found '$old')" } }
    elseif (!$old -or $old -like "$Version*") { throw "Previous version of TD-$role was not installed (found '$old')" }
  }
  Pass "previous version of all four components installed ($((Installed-Entry 'Server').DisplayVersion))"
}
foreach ($role in $roles) { Install-Interactive (Find-Installer $Installers $role) $role }
Get-Process -Name 'TD-*' -ErrorAction SilentlyContinue | Stop-Process -Force
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
foreach ($role in $roles) {
  $entry = Installed-Entry $role
  if (!$entry -or $entry.DisplayVersion -notlike "$Version*") { throw "TD-$role is not registered as version $Version (found '$($entry.DisplayVersion)')" }
  $target = Check-Link (Join-Path $desktop "TD-$role.lnk") $role 'Desktop'
  $start = Start-Link $role
  $startTarget = Check-Link $start $role 'Start-menu'
  if ($startTarget -ne $target) { throw "Desktop and Start-menu shortcuts for TD-$role open different programs" }
  Check-Opens (Join-Path $desktop "TD-$role.lnk") $target $role 'Desktop'
  Check-Opens $start $target $role 'Start-menu'
}
$targets = $roles | ForEach-Object { (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop "TD-$_.lnk")).TargetPath }
if (@($targets | Select-Object -Unique).Count -ne 4) { throw "Two components share one program: $($targets -join ', ')" }
$label = if ($Previous) { 'upgraded over the previous version' } else { 'installed side by side' }
Pass "all four components $label on one PC: every desktop and Start-menu shortcut opens its own program and window"
