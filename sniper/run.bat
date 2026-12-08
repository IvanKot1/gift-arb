@echo off
chcp 65001 >nul
REM run.bat — запуск API снайпера в отдельном окне
cd /d "%~dp0"
title SNIPER-API
echo ============================================
echo   SNIPER API  -  http://127.0.0.1:8787
echo ============================================
node api-server.js
echo.
echo [API остановлен] Код выхода: %ERRORLEVEL%
pause
