<#
.SYNOPSIS
    Uninstalls the Listening Stats Auto-Backup Spicetify extension and stops the service.
#>

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

# 1. Stop receiver
& (Join-Path $ScriptDir "stop_backup_receiver.ps1")

# 2. Remove Windows Startup shortcut
$startupFolder = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
$shortcutPath = Join-Path $startupFolder "ListeningStatsBackupReceiver.lnk"
if (Test-Path $shortcutPath) {
    Remove-Item -Path $shortcutPath -Force
    Write-Host "Removed Startup shortcut." -ForegroundColor Green
}

# 3. Remove extension from Spicetify
try {
    $userdata = (spicetify path userdata).Trim()
} catch {
    $userdata = Join-Path $env:APPDATA "spicetify"
}

$destExtension = Join-Path $userdata "Extensions\listening-stats-autobackup.js"
if (Test-Path $destExtension) {
    Remove-Item -Path $destExtension -Force
    Write-Host "Removed extension file from Spicetify Extensions." -ForegroundColor Green
}

spicetify config extensions listening-stats-autobackup.js-
spicetify apply

Write-Host "Listening Stats Auto-Backup uninstalled successfully." -ForegroundColor Green
