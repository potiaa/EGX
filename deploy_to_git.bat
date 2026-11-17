@echo off
chcp 65001 >nul
title EGX PRO — GitHub Auto-Deploy
cd /d "%~dp0"
node deploy.js
echo.
pause
