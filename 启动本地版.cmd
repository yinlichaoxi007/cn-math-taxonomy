@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 22 or newer first.
  pause
  exit /b 1
)
node local\server.mjs
pause
