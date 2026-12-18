@echo off
chcp 65001 >nul
node "%~dp0relaunch-antigravity-themed.mjs" %*
if errorlevel 1 (
  echo.
  echo Failed to relaunch Antigravity. Check relaunch.log for details.
  pause >nul
)
