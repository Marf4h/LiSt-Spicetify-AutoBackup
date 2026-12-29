<#
.SYNOPSIS
    Installer & Setup for Listening Stats Auto-Backup (Spicetify Extension & Service)
#>

param (
    [string]$BackupFolder = "",
    [switch]$NoAutoStart = $false
)

Write-Host "==========================================================" -ForegroundColor Green
Write-Host " Listening Stats Auto-Backup Setup" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$ExtensionFile = Join-Path $ScriptDir "listening-stats-autobackup.js"

if (-not (Test-Path $ExtensionFile)) {
    Write-Error "Could not find $ExtensionFile! Aborting."
    exit 1
}

# 1. Ask for or configure target backup folder
if ([string]::IsNullOrWhiteSpace($BackupFolder)) {
    $defaultBackups = Join-Path $ScriptDir "backups"
    Write-Host "`nWhere would you like to save your Listening Stats backups?" -ForegroundColor Yellow
    Write-Host "Press [Enter] to use default: $defaultBackups" -ForegroundColor Cyan
    $userPath = Read-Host "Enter full path"
    if ([string]::IsNullOrWhiteSpace($userPath)) {
        $BackupFolder = $defaultBackups
    } else {
        $BackupFolder = $userPath.Trim('"')
    }
}

if (-not (Test-Path $BackupFolder)) {
    New-Item -ItemType Directory -Path $BackupFolder -Force | Out-Null
    Write-Host "Created backup directory: $BackupFolder" -ForegroundColor Green
}

# Update python / config json
python (Join-Path $ScriptDir "backup_receiver.py") --set-folder "$BackupFolder"

# 2. Locate Spicetify directories
Write-Host "`nConfiguring Spicetify extension..." -ForegroundColor Yellow
try {
    $userdata = (spicetify path userdata).Trim()
} catch {
    $userdata = Join-Path $env:APPDATA "spicetify"
}

$extDestDir = Join-Path $userdata "Extensions"
if (-not (Test-Path $extDestDir)) {
    New-Item -ItemType Directory -Path $extDestDir -Force | Out-Null
}

$destExtension = Join-Path $extDestDir "listening-stats-autobackup.js"
Copy-Item -Path $ExtensionFile -Destination $destExtension -Force
Write-Host "Copied extension to $destExtension" -ForegroundColor Green

# 3. Add to Spicetify config and apply
Write-Host "Enabling extension in Spicetify..." -ForegroundColor Yellow
spicetify config extensions listening-stats-autobackup.js
Write-Host "Applying Spicetify configuration..." -ForegroundColor Yellow
spicetify apply

# 4. Configure Windows Startup shortcut if requested
if (-not $NoAutoStart) {
    $startupFolder = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
    $shortcutPath = Join-Path $startupFolder "ListeningStatsBackupReceiver.lnk"
    $vbsPath = Join-Path $ScriptDir "start_backup_receiver.vbs"

    $WshShell = New-Object -ComObject WScript.Shell
    $shortcut = $WshShell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = "wscript.exe"
    $shortcut.Arguments = "`"$vbsPath`""
    $shortcut.WorkingDirectory = $ScriptDir
    $shortcut.Description = "Listening Stats Auto-Backup Background Receiver"
    $shortcut.Save()
    Write-Host "`nCreated Windows Startup shortcut at: $shortcutPath" -ForegroundColor Green
}

# 5. Start receiver right now
Write-Host "`nStarting background receiver..." -ForegroundColor Yellow
$vbsPath = Join-Path $ScriptDir "start_backup_receiver.vbs"
Start-Process "wscript.exe" -ArgumentList "`"$vbsPath`"" -WorkingDirectory $ScriptDir

Start-Sleep -Seconds 2
$port = 48201
$configFile = Join-Path $ScriptDir "backup_config.json"
if (Test-Path $configFile) {
    try {
        $config = Get-Content -Path $configFile -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $parsedPort = 0
        if ($null -ne $config.port -and [int]::TryParse([string]$config.port, [ref]$parsedPort) -and $parsedPort -gt 0 -and $parsedPort -le 65535) {
            $port = $parsedPort
        }
    } catch {
        # Keep fallback port if config cannot be parsed
    }
}
try {
    $check = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/status" -TimeoutSec 3 -ErrorAction SilentlyContinue
    if ($check -and $check.status -eq "online") {
        Write-Host "Receiver is running successfully on port $port!" -ForegroundColor Green
        Write-Host "Backups will be saved to: $($check.backup_directory)" -ForegroundColor Green
    }
} catch {
    Write-Warning "Could not verify background receiver status immediately. You can check with 'python backup_receiver.py --status'."
}

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host " Installation Complete!" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
Write-Host "1. In Spotify, click your Profile / Top Menu to open 'Listening Stats Auto-Backup'."
Write-Host "2. Choose your preferred interval (e.g. 24h) and format (JSON v3, Raw Array, or CSV)."
Write-Host "3. You can click 'Backup Now' anytime to test an immediate export."
