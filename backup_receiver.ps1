<#
.SYNOPSIS
    Listening Stats Auto-Backup Receiver (PowerShell Edition)
.DESCRIPTION
    A native PowerShell background listener that receives backups from Spicetify
    and saves them directly into your chosen backup folder.
#>

param (
    [string]$SetFolder = "",
    [switch]$Status = $false,
    [switch]$Organize = $false,
    [int]$Port = 48201
)

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$ConfigFile = Join-Path $ScriptDir "backup_config.json"

function Load-Config {
    if (Test-Path $ConfigFile) {
        try {
            return Get-Content -Raw $ConfigFile | ConvertFrom-Json
        } catch {
            Write-Warning "Failed to read $ConfigFile, creating default."
        }
    }
    $default = [PSCustomObject]@{
        backup_directory = (Join-Path $ScriptDir "backups")
        port = $Port
        keep_max_backups = 30
        save_latest_copy = $true
        watch_downloads = $true
        downloads_directory = (Join-Path $env:USERPROFILE "Downloads")
    }
    $default | ConvertTo-Json -Depth 4 | Set-Content -Path $ConfigFile -Encoding UTF8
    return $default
}

function Save-Config($cfg) {
    $cfg | ConvertTo-Json -Depth 4 | Set-Content -Path $ConfigFile -Encoding UTF8
}

$config = Load-Config

if ($SetFolder -ne "") {
    $resolved = (Resolve-Path -Path $SetFolder -ErrorAction SilentlyContinue)
    if (-not $resolved) {
        $resolved = New-Item -ItemType Directory -Path $SetFolder -Force
    }
    $config.backup_directory = $resolved.Path
    Save-Config $config
    Write-Host "[Config Updated] Backup folder set to: $($config.backup_directory)" -ForegroundColor Green
    exit 0
}

if ($Status) {
    Write-Host "=== Listening Stats Backup Status ===" -ForegroundColor Cyan
    Write-Host "Target Folder    : $($config.backup_directory)"
    Write-Host "Server Port      : $($config.port)"
    Write-Host "Downloads Folder : $($config.downloads_directory)"
    if (Test-Path $config.backup_directory) {
        $files = Get-ChildItem -Path $config.backup_directory -Filter "listening-stats-*.*"
        Write-Host "Total Backups    : $($files.Count)"
        if ($files.Count -gt 0) {
            Write-Host "`nRecent Backups:"
            $files | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object {
                $mb = [math]::Round($_.Length / 1MB, 2)
                Write-Host "  - $($_.Name) ($mb MB, $($_.LastWriteTime))"
            }
        }
    }
    exit 0
}

# Ensure directory exists
if (-not (Test-Path $config.backup_directory)) {
    New-Item -ItemType Directory -Path $config.backup_directory -Force | Out-Null
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$($config.port)/"
$listener.Prefixes.Add($prefix)

try {
    $listener.Start()
} catch {
    Write-Error "Cannot start listener on $prefix : $_"
    exit 1
}

Write-Host "==========================================================" -ForegroundColor Green
Write-Host " Listening Stats Auto-Backup Receiver (PowerShell)" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
Write-Host " * Target Folder   : $($config.backup_directory)"
Write-Host " * Listening on    : $prefix"
Write-Host " * Retain Limit    : $($config.keep_max_backups)"
Write-Host "Ready. Press Ctrl+C to stop.`n"

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response

        # Add CORS Headers
        $response.AddHeader("Access-Control-Allow-Origin", "*")
        $response.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        $response.AddHeader("Access-Control-Allow-Headers", "Content-Type")

        if ($request.HttpMethod -eq "OPTIONS") {
            $response.StatusCode = 204
            $response.Close()
            continue
        }

        if ($request.HttpMethod -eq "GET" -and ($request.RawUrl -eq "/api/status" -or $request.RawUrl -eq "/")) {
            $files = Get-ChildItem -Path $config.backup_directory -Filter "listening-stats-*.*" -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "*latest*" }
            $totalBytes = 0
            if ($files) { ($files | Measure-Object -Property Length -Sum).Sum }
            $totalMb = if ($files) { [math]::Round(($files | Measure-Object -Property Length -Sum).Sum / 1MB, 2) } else { 0 }
            
            $statusObj = @{
                status = "online"
                service = "PowerShell Backup Receiver"
                backup_directory = $config.backup_directory
                total_backups = if ($files) { $files.Count } else { 0 }
                total_size_mb = $totalMb
                keep_max_backups = if ($config.keep_max_backups) { $config.keep_max_backups } else { 30 }
            }
            $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes(($statusObj | ConvertTo-Json))
            $response.ContentType = "application/json"
            $response.ContentLength64 = $jsonBytes.Length
            $response.OutputStream.Write($jsonBytes, 0, $jsonBytes.Length)
            $response.Close()
            continue
        }

        if ($request.HttpMethod -eq "POST" -and $request.RawUrl -eq "/api/config") {
            $reader = New-Object System.IO.StreamReader($request.InputStream, [System.Text.Encoding]::UTF8)
            $body = $reader.ReadToEnd()
            $payload = $body | ConvertFrom-Json

            if ($payload.keep_max_backups -ne $null) {
                $config.keep_max_backups = [int]$payload.keep_max_backups
                Save-Config $config
            }
            if ($payload.backup_directory) {
                $config.backup_directory = $payload.backup_directory
                Save-Config $config
            }

            # Prune old backups
            if ($config.keep_max_backups -gt 0) {
                $files = Get-ChildItem -Path $config.backup_directory -Filter "listening-stats-*.*" -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "*latest*" } | Sort-Object LastWriteTime
                if ($files.Count -gt $config.keep_max_backups) {
                    $excess = $files | Select-Object -First ($files.Count - $config.keep_max_backups)
                    $excess | Remove-Item -Force
                }
            }

            $filesAfter = Get-ChildItem -Path $config.backup_directory -Filter "listening-stats-*.*" -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "*latest*" }
            $totalMb = if ($filesAfter) { [math]::Round(($filesAfter | Measure-Object -Property Length -Sum).Sum / 1MB, 2) } else { 0 }

            $resObj = @{
                success = $true
                keep_max_backups = $config.keep_max_backups
                total_backups = if ($filesAfter) { $filesAfter.Count } else { 0 }
                total_size_mb = $totalMb
            }
            $resBytes = [System.Text.Encoding]::UTF8.GetBytes(($resObj | ConvertTo-Json))
            $response.ContentType = "application/json"
            $response.ContentLength64 = $resBytes.Length
            $response.OutputStream.Write($resBytes, 0, $resBytes.Length)
            $response.Close()
            continue
        }

        if ($request.HttpMethod -eq "POST" -and $request.RawUrl -eq "/api/backup") {
            $reader = New-Object System.IO.StreamReader($request.InputStream, [System.Text.Encoding]::UTF8)
            $body = $reader.ReadToEnd()
            $payload = $body | ConvertFrom-Json

            $filename = [System.IO.Path]::GetFileName($payload.filename)
            $savePath = Join-Path $config.backup_directory $filename

            [System.IO.File]::WriteAllText($savePath, $payload.content, [System.Text.Encoding]::UTF8)
            Write-Host "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Saved backup: $savePath ($($payload.count) plays)" -ForegroundColor Cyan

            if ($config.save_latest_copy) {
                $ext = [System.IO.Path]::GetExtension($filename)
                $latestPath = Join-Path $config.backup_directory "listening-stats-latest$ext"
                Copy-Item -Path $savePath -Destination $latestPath -Force
            }

            # Response
            $resObj = @{
                success = $true
                savedPath = $savePath
                filename = $filename
                count = $payload.count
            }
            $resBytes = [System.Text.Encoding]::UTF8.GetBytes(($resObj | ConvertTo-Json))
            $response.ContentType = "application/json"
            $response.ContentLength64 = $resBytes.Length
            $response.OutputStream.Write($resBytes, 0, $resBytes.Length)
            $response.Close()
            continue
        }

        $response.StatusCode = 404
        $response.Close()
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
