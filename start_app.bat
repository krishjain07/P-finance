@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

title FinLedger - Personal Finance Server

for /f "delims=" %%i in ('python -c "import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(0.5); s.connect(('8.8.8.8', 80)); print(s.getsockname()[0]); s.close()" 2^>nul') do set LOCAL_IP=%%i
if "%LOCAL_IP%"=="" (
    for /f "delims=" %%i in ('python -c "import socket; print(socket.gethostbyname(socket.gethostname()))" 2^>nul') do set LOCAL_IP=%%i
)
if "%LOCAL_IP%"=="" set LOCAL_IP=127.0.0.1

echo ========================================================
echo   FinLedger - Personal Finance Tracker
echo ========================================================
echo   PC Access   : http://localhost:8000
echo   Phone (WiFi): http://%LOCAL_IP%:8000
echo ========================================================
echo   Press Ctrl+C in this window to stop the server.
echo.

for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8000 " ^| findstr "LISTENING"') do (
    echo   Stopping previous server instance (PID %%a^)...
    taskkill /F /PID %%a >nul 2>&1
)

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8000"
python app.py
pause
