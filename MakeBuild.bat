@echo off
chcp 65001 >nul
color 0B

echo ==================================================
echo   Автоматическая сборка AI Transcriber
echo ==================================================
echo.

cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build.ps1" %*
set "BuildExitCode=%errorlevel%"

echo.
pause
exit /b %BuildExitCode%
