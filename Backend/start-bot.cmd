@echo off
REM Start the WhatsApp AI bot with plain `node server.js` at user logon.
REM Skips the start if the bot is already running (port 3000 already in use),
REM so the Task Scheduler never fights with a manual `node server.js` terminal.
cd /d "%~dp0"

REM Check if port 3000 is already listening -> bot already running
netstat -ano | findstr ":3000" > "%TEMP%\wa_bot_port.txt" 2>nul
findstr /C:"LISTENING" "%TEMP%\wa_bot_port.txt" >nul 2>&1
if %errorlevel%==0 (
  del "%TEMP%\wa_bot_port.txt" >nul 2>&1
  echo WhatsApp AI Bot is already running on port 3000. Skipping start.
  exit /b 0
)
del "%TEMP%\wa_bot_port.txt" >nul 2>&1

start "WhatsApp AI Bot" /min cmd /c "node server.js >> logs\node-server.log 2>&1"

