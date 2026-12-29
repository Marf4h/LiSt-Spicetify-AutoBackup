<#
.SYNOPSIS
    Stops the background Listening Stats Auto-Backup Receiver.
#>

$port = 48201
$connections = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue

if ($connections) {
    foreach ($conn in $connections) {
        $p = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        if ($p) {
            Write-Host "Stopping backup receiver process (PID: $($p.Id), Name: $($p.ProcessName))..." -ForegroundColor Yellow
            Stop-Process -Id $p.Id -Force
            Write-Host "Backup receiver stopped." -ForegroundColor Green
        }
    }
} else {
    Write-Host "No backup receiver running on port $port." -ForegroundColor Cyan
}
