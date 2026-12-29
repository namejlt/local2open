@echo off
setlocal
node "%~dp0scripts\service.js" start %*
set "code=%ERRORLEVEL%"
if not "%code%"=="0" pause
exit /b %code%
