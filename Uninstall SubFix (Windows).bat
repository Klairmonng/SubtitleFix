@echo off
setlocal EnableExtensions
title SubFix uninstaller
set "APPDIR=%LOCALAPPDATA%\SubFix"
echo.
echo    This removes SubFix, its shortcuts and its VLC extension.
echo    Subtitle files SubFix saved next to your videos are kept.
echo.
choice /C YN /N /M "    Continue? [Y/N] "
if errorlevel 2 exit /b 0
if exist "%APPDIR%\venv\Scripts\python.exe" "%APPDIR%\venv\Scripts\python.exe" -m subfix --uninstall-integrations
rmdir /s /q "%APPDIR%" 2>nul
choice /C YN /N /M "    Also delete your SubFix settings? [Y/N] "
if errorlevel 2 goto done
rmdir /s /q "%APPDATA%\SubFix" 2>nul
:done
echo    SubFix was removed.
pause
