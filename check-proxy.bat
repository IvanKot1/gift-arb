@echo off
chcp 65001 >nul
REM ============================================================
REM  check-proxy.bat — проверить MRKT через конкретный прокси.
REM  Введи адрес, который нашёл в настройках VPN-расширения:
REM  например http://127.0.0.1:1080 или socks5://host:1080
REM ============================================================
cd /d "%~dp0"

set /p PX=Адрес прокси (http://host:port или socks5://host:port): 

if "%PX%"=="" (
    echo Прокси не введён.
    pause
    exit /b 1
)

echo.
echo Проверяем через: %PX%
echo.
python arbitrage\mrkt_check.py --proxy %PX%
if errorlevel 9009 py -3 arbitrage\mrkt_check.py --proxy %PX%

echo.
pause
