@echo off
chcp 65001 >nul
REM ============================================================
REM  stop-all.bat — гасит API снайпера (по порту) и окно радара
REM ============================================================
setlocal

echo Останавливаю API снайпера (порт 8787)...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8787" ^| findstr "LISTENING"') do (
    taskkill /F /PID %%p >nul 2>&1
    echo   процесс PID %%p остановлен
)

echo Останавливаю арбитражник...
taskkill /F /FI "WINDOWTITLE eq ARBITRAGE-BOT*" >nul 2>&1
taskkill /F /FI "WINDOWTITLE eq SNIPER-API*" >nul 2>&1

echo Готово.
timeout /t 2 /nobreak >nul
