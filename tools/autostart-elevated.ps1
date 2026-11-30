<#
  npm run autostart:elevated:on | autostart:elevated:off | autostart:elevated:status

  Starts SkynetOS AS ADMINISTRATOR at logon, with no UAC prompt, for THIS user on THIS machine.

  William, 2026-11-28, asked how the console's agents should get admin rights, chose this: a
  Windows scheduled task, "Run with highest privileges", at logon. Embedded sessions are children
  of SkynetOS (docs/12-CONSOLE.md), so every agent then runs elevated from the moment he logs in.
  That is the widest of the three choices he was offered, and docs/07 § The console says what it
  means: anything that can reach an agent, a paired phone included, acts as administrator.

  ON must be run from an ELEVATED PowerShell (Windows only lets an administrator create a task
  that runs with highest privileges). That one UAC prompt is the last one.

  It reuses the login script `npm run autostart:on` writes (%APPDATA%\SkynetOS\boot.vbs), and
  REMOVES the ordinary start-with-Windows Run value: with both, two copies start at logon, and the
  second (not elevated) takes over from the first (services/instance.ts, newest copy wins).

  Nothing in SkynetOS runs this. It is William's to run, and `off` undoes all of it.
#>
param([Parameter(Position = 0)][ValidateSet('on', 'off', 'status')][string]$Action = 'status')

$ErrorActionPreference = 'Stop'
$TaskName = 'SkynetOS (elevated)'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$RunValue = 'SkynetOS'
$Vbs = Join-Path $env:APPDATA 'SkynetOS\boot.vbs'
$WScript = Join-Path $env:SystemRoot 'System32\wscript.exe'

function Test-Elevated {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  return ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-SkynetTask { Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }

switch ($Action) {
  'status' {
    $task = Get-SkynetTask
    $run = (Get-ItemProperty -Path $RunKey -Name $RunValue -ErrorAction SilentlyContinue).$RunValue
    if ($task) { "ELEVATED START: ON  ($($task.State); runs $($task.Actions[0].Execute) $($task.Actions[0].Arguments))" }
    else { 'ELEVATED START: OFF' }
    if ($run) { "ORDINARY START (Run key): ON  $run" } else { 'ORDINARY START (Run key): OFF' }
    if ($task -and $run) { 'WARNING: both are on. Two copies will start at logon and the second, not elevated, wins. Run: npm run autostart:off' }
  }

  'on' {
    if (-not (Test-Elevated)) {
      Write-Error 'Run this from an elevated PowerShell (right-click, Run as administrator). Creating a task that runs with highest privileges needs it, once.'
    }
    if (-not (Test-Path $Vbs)) {
      Write-Error "No login script at $Vbs. Run 'npm run autostart:on' from the SkynetOS repo first (it writes it), then this again."
    }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action_ = New-ScheduledTaskAction -Execute $WScript -Argument "`"$Vbs`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    # Interactive: it runs in his desktop session (it has windows), only while he is logged on.
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action_ -Trigger $trigger -Principal $principal -Settings $settings -Force `
      -Description 'Starts SkynetOS elevated at logon, so the console''s agents run as administrator (docs/12-CONSOLE.md). Remove with: npm run autostart:elevated:off' | Out-Null
    if (Get-ItemProperty -Path $RunKey -Name $RunValue -ErrorAction SilentlyContinue) {
      Remove-ItemProperty -Path $RunKey -Name $RunValue
      'Removed the ordinary start-with-Windows entry (the task replaces it).'
    }
    "ELEVATED START: ON. SkynetOS starts as administrator at your next logon."
    "To start it elevated now without logging off:  Start-ScheduledTask -TaskName '$TaskName'"
  }

  'off' {
    if (Get-SkynetTask) {
      if (-not (Test-Elevated)) { Write-Error 'Run this from an elevated PowerShell: the task was created with highest privileges.' }
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      'ELEVATED START: OFF. The task is removed.'
    } else { 'ELEVATED START was already off.' }
    "Start with Windows is now off entirely. For the ordinary (not elevated) start: npm run autostart:on"
  }
}
