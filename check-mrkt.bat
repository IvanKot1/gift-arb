@echo off
chcp 65001 >nul
REM ============================================================
REM  check-mrkt.bat — проверить доступ к MRKT API с этого ПК.
REM  Двойной клик. Ничего не покупает, токен не печатает.
REM ============================================================
cd /d "%~dp0"

echo.
echo ==== Проверка MRKT API ====
echo Убедись, что VPN включён.
echo.

python arbitrage\mrkt_check.py
if errorlevel 9009 (
    echo.
    echo Python не найден в PATH, пробую py -3...
    py -3 arbitrage\mrkt_check.py
)

echo.
echo ==== Готово. Скопируй этот вывод в чат ====
pause
