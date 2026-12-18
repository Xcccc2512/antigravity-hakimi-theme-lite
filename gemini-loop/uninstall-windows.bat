@echo off
chcp 65001 >nul
setlocal
set "SCRIPT_DIR=%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  node "%SCRIPT_DIR%uninstall.mjs" %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%uninstall-windows-autostart.ps1" %*
)
echo.
pause
