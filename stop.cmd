@echo off
setlocal
node "%~dp0scripts\service.js" stop %*
set "code=%ERRORLEVEL%"
if not "%code%"=="0" pause
exit /b %code%
