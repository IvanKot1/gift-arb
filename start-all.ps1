<#
    start-all.ps1 — то же самое, но на PowerShell (аккуратнее с путями,
    в которых есть пробелы).

    Запуск (из папки gift-arb):
        powershell -ExecutionPolicy Bypass -File .\start-all.ps1

    Если PowerShell ругается на политику выполнения — используй start-all.bat,
    он не требует никаких разрешений.
#>

$root = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $root ".env"))) {
    Write-Host "Нет файла .env. Скопируй .env.example в .env и заполни." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path (Join-Path $root "sniper\node_modules\express"))) {
    Write-Host "Устанавливаю зависимости Node.js..." -ForegroundColor Yellow
    Start-Process -FilePath "npm.cmd" -ArgumentList "install", "--no-audit", "--no-fund" `
        -WorkingDirectory (Join-Path $root "sniper") -Wait -NoNewWindow
}

Write-Host "Запускаю API снайпера..." -ForegroundColor Cyan
Start-Process -FilePath "cmd.exe" -ArgumentList "/k", "node api-server.js" `
    -WorkingDirectory (Join-Path $root "sniper")

Start-Sleep -Seconds 3

Write-Host "Запускаю арбитражник..." -ForegroundColor Cyan
Start-Process -FilePath "cmd.exe" -ArgumentList "/k", "python main.py" `
    -WorkingDirectory (Join-Path $root "arbitrage")

Start-Sleep -Seconds 4

try {
    $health = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:8787/health" -TimeoutSec 4
    Write-Host "API отвечает: $($health.Content)" -ForegroundColor Green
} catch {
    Write-Host "API НЕ отвечает — смотри окно SNIPER-API" -ForegroundColor Red
}
