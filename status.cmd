@echo off
setlocal
node "%~dp0scripts\service.js" status %*
exit /b %ERRORLEVEL%
