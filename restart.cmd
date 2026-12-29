@echo off
setlocal
node "%~dp0scripts\service.js" restart %*
set "code=%ERRORLEVEL%"
if not "%code%"=="0" pause
exit /b %code%
