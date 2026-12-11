@echo off
rem Avvia il Notiziario e apre il browser su http://127.0.0.1:8765/
cd /d "%~dp0"
python server.py
pause
