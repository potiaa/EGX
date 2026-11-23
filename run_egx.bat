@echo off
chcp 65001 >nul
title EGX PRO - TradingView Live Terminal
color 0B

echo ===================================================
echo     EGX PRO - TradingView Live Egyptian Stocks
echo ===================================================
echo.

cd /d "%~dp0"

echo [+] Checking environment...
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [X] Node.js is not found in PATH!
    pause
    exit /b
)

echo [+] Starting EGX PRO server...
start /b "" node --max-old-space-size=384 --expose-gc server.js

echo [+] Opening browser at: http://localhost:3000
timeout /t 2 >nul
start http://localhost:3000

echo.
echo ===================================================
echo   EGX PRO is running successfully at http://localhost:3000
echo ===================================================
echo.
pause