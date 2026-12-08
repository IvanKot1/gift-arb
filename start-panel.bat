@echo off
chcp 65001 >nul
REM ============================================================
REM  start-panel.bat — поднимает ТОЛЬКО панель (API снайпера).
REM  Ботов дальше запускаешь кнопками в панели — с компьютера
REM  или с телефона. Удобно, когда компьютер включил, а работать
REM  собираешься не за ним.
REM ============================================================
setlocal
cd /d "%~dp0"

if not exist ".env" (
    echo [ОШИБКА] Нет файла .env
    pause
    exit /b 1
)

echo Запускаю панель...
start "SNIPER-API" "%~dp0sniper\run.bat"

timeout /t 3 /nobreak >nul

echo.
echo Панель: http://127.0.0.1:8787/dashboard
echo Боты запускаются кнопками внутри панели.
echo Для доступа с телефона один раз настрой Tailscale — см. REMOTE.md.
echo.
pause
