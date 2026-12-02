@echo off
cd /d "%~dp0"
node fill-expenses.js %*
pause
