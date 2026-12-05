# Registers the hourly Windows scheduled task that runs scripts/after-pipeline.mjs from this folder.
# Run once from the repository folder:  powershell -ExecutionPolicy Bypass -File scripts\install-outreach-task.ps1
# Remove it with:  Unregister-ScheduledTask -TaskName "Design Alchemy outreach" -Confirm:$false
$repo = (Resolve-Path "$PSScriptRoot\..").Path
$node = (Get-Command node).Source
$cmd = "cd /d `"$repo`" && `"$node`" scripts\after-pipeline.mjs >> .outreach\after-pipeline.log 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $cmd"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Hours 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
Register-ScheduledTask -TaskName 'Design Alchemy outreach' -Action $action -Trigger $trigger -Settings $settings -Description 'After the weekly pipeline and email outreach, sends the WhatsApp messages and lead summary.' -Force | Out-Null
Write-Output "Scheduled task 'Design Alchemy outreach' runs every hour from $repo"
