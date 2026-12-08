@echo off
chcp 65001 >nul
REM ============================================================
REM  start-all.bat — поднимает ОБА бота: сначала API, потом радар
REM  Двойной клик по этому файлу. Остановка — Ctrl+C в каждом окне
REM  или stop-all.bat.
REM ============================================================
setlocal
cd /d "%~dp0"

if not exist ".env" (
    echo [ОШИБКА] Нет файла .env
    echo Скопируй .env.example в .env и заполни BRIDGE_SECRET и PORTALS_AUTH_TOKEN.
    pause
    exit /b 1
)

if not exist "sniper\node_modules\express" (
    echo [SETUP] Первый запуск: устанавливаю зависимости Node.js...
    pushd "sniper"
    call npm install --no-audit --no-fund
    popd
)

echo [1/2] Запускаю API снайпера...
start "SNIPER-API" "%~dp0sniper\run.bat"

REM ждём, пока сервер поднимется, иначе радар не сможет отправить сигнал
timeout /t 3 /nobreak >nul

echo [2/2] Запускаю арбитражник...
start "ARBITRAGE-BOT" "%~dp0arbitrage\run.bat"

timeout /t 4 /nobreak >nul

echo.
echo --- Проверка связи с API ---
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8787/health' -TimeoutSec 4).Content } catch { 'API НЕ отвечает — смотри окно SNIPER-API' }"

echo.
echo Оба процесса запущены в отдельных окнах.
echo   SNIPER-API   — окно с логами покупок
echo   ARBITRAGE-BOT — окно со сканированием
echo.
pause
