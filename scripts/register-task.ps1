# Registers the daily run in Windows Task Scheduler (current user, only while logged on).
# Default 12:30 local time (in Israel that is after techmap's daily update, about 11:15).
# macOS / Linux: scripts/schedule-cron.sh instead.
#   powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 [-At 12:30]
# Remove with: Unregister-ScheduledTask -TaskName 'Couchpilot Daily' -Confirm:$false
param([string]$At = '12:30')

$root = Split-Path -Parent $PSScriptRoot
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\scripts\daily.ps1`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName 'Couchpilot Daily' -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Couchpilot: discover, score, digest, auto-apply (fit >= 85)' -Force | Out-Null
Write-Output "Registered 'Couchpilot Daily' at $At. Run now with: Start-ScheduledTask -TaskName 'Couchpilot Daily'"
