@echo off
rem videoQ launcher for Windows. Double-click this file.
rem Starts the server, opens the dashboard, and keeps the log window open.

setlocal EnableExtensions
title videoQ

rem Work from this file's own folder, so a double-click from Explorer works.
cd /d "%~dp0"

rem Second instance of this same file: wait for boot, then open the browser.
if /i "%~1"=="--open" goto open_dashboard

if not defined PORT set "PORT=4321"

echo.
echo   videoQ
echo   ------
echo.

rem --- Is Node.js installed? --------------------------------------------------
where node >nul 2>nul
if errorlevel 1 goto no_node

rem --- Is it Node.js 20 or newer? ---------------------------------------------
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
if errorlevel 1 goto old_node

rem --- Already running on this port? Just open the dashboard. -----------------
node -e "fetch('http://127.0.0.1:%PORT%/api/health',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto already_running

rem --- Fresh start: open the browser shortly after the server boots. ----------
start "" /min "%~f0" --open %PORT%

echo   Dashboard: http://localhost:%PORT%
echo   Leave this window open. Close it or press Ctrl+C to stop videoQ.
echo.

node server/index.js
set "EXITCODE=%ERRORLEVEL%"

echo.
echo   videoQ stopped (exit code %EXITCODE%).
if not "%EXITCODE%"=="0" echo   The error is printed above.
echo.
pause
exit /b %EXITCODE%

:already_running
echo   videoQ is already running on http://localhost:%PORT%
echo   Opening the dashboard instead of starting a second copy.
start "" http://localhost:%PORT%
node -e "setTimeout(()=>{},3000)"
exit /b 0

:open_dashboard
node -e "setTimeout(()=>{},4000)"
start "" http://localhost:%~2
exit /b 0

:no_node
echo   Node.js was not found on this PC.
echo.
echo   Install Node.js 20 or newer from https://nodejs.org
echo   then double-click this file again.
echo.
pause
exit /b 1

:old_node
echo   Installed Node.js version:
node -v
echo.
echo   videoQ needs Node.js 20 or newer (it is built and tested on Node 24).
echo   Update from https://nodejs.org then double-click this file again.
echo.
pause
exit /b 1
