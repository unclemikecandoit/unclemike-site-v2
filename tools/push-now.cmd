@echo off
cd /d "%~dp0.."
if not exist .local mkdir .local
git push -u origin new-site > .local\push-output.txt 2>&1
echo EXIT=%ERRORLEVEL% > .local\push-result.txt
