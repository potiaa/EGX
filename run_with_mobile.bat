@echo off
chcp 65001 >nul
title EGX PRO - تشغيل المنصة مع رابط الموبايل المباشر
color 0A

echo ========================================================
echo     EGX PRO - تشغيل المنصة الموحدة للكمبيوتر والموبايل
echo ========================================================
echo.

cd /d "%~dp0"

echo [+] جاري فحص بيئة العمل...
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [X] خطأ: Node.js غير مثبت في المسار الافتراضي!
    pause
    exit /b
)

echo [+] جاري إطلاق سيرفر المنصة المحلي...
start /b "" node --max-old-space-size=384 --expose-gc server.js

timeout /t 1 >nul

echo [+] جاري فتح المتصفح على الكمبيوتر...
start http://localhost:3000

echo [+] جاري تجهيز رابط الموبايل المباشر عبر Cloudflare...
node start_tunnel.js

pause