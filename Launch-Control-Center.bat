@echo off
cd /d "%~dp0"
echo Starting DDB Ticket Booking Mission Control on http://127.0.0.1:4000 ...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:4000"
".venv\Scripts\python.exe" control_center.py --host 127.0.0.1 --port 4000
pause
