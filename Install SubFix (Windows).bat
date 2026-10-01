@echo off
setlocal EnableExtensions
title SubFix installer
cd /d "%~dp0"
echo.
echo    SubFix - subtitles that fit
echo    ===========================
echo    Installs SubFix for your Windows user (no admin rights needed).
echo    It adds a SubFix shortcut, Send to ^> SubFix in the right-click menu,
echo    and View ^> SubFix inside VLC.
echo.

set "APPDIR=%LOCALAPPDATA%\SubFix"
set "VENV=%APPDIR%\venv"
set "PY="

rem ---- 1. Find Python 3.10 - 3.13 (with Tkinter) -----------------------------------------
call :findpy
if defined PY goto havepy

echo    Python 3.10-3.13 was not found on this computer.
where winget >nul 2>nul
if errorlevel 1 goto nopython
echo    Installing Python 3.12 with winget (Microsoft's app installer)...
echo.
winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
call :findpy
if defined PY goto havepy

:nopython
echo.
echo    Please install Python 3.12 from https://www.python.org/downloads/windows/
echo    then run this installer again.
start "" "https://www.python.org/downloads/windows/"
goto fail

:havepy
echo    Using Python: %PY%
echo.

rem ---- 2. Private environment + SubFix ------------------------------------------------------
echo    [1/4] Creating SubFix's own Python environment...
if not exist "%APPDIR%" mkdir "%APPDIR%"
"%PY%" -m venv --clear "%VENV%"
if errorlevel 1 goto fail
"%VENV%\Scripts\python.exe" -m pip install --disable-pip-version-check -q --upgrade pip
echo    [2/4] Downloading and installing SubFix and its helpers (a few minutes)...
"%VENV%\Scripts\python.exe" -m pip install --disable-pip-version-check "%~dp0app"
if errorlevel 1 goto fail
"%VENV%\Scripts\python.exe" -m pip install --disable-pip-version-check -q tkinterdnd2 >nul 2>nul

rem ---- 3. Optional AI add-on -----------------------------------------------------------------
echo.
echo    Optional: the AI add-on creates subtitles from the movie's audio when none can be
echo    found online (about 300 MB, slow on normal computers). You can skip it.
choice /C YN /N /T 60 /D N /M "    Install the AI add-on? [Y/N] "
if errorlevel 2 goto noai
echo    Installing the AI add-on...
"%VENV%\Scripts\python.exe" -m pip install --disable-pip-version-check faster-whisper
if errorlevel 1 echo    (The AI add-on could not be installed - SubFix works fine without it.)
:noai

rem ---- 4. Shortcuts, Send To, VLC extension --------------------------------------------------
echo.
echo    [3/4] Adding shortcuts and the VLC extension...
"%VENV%\Scripts\python.exe" -m subfix --install-integrations
echo.
echo    [4/4] Done! Starting SubFix...
start "" "%VENV%\Scripts\pythonw.exe" -m subfix --gui
echo.
echo    How to use it:
echo      * Right-click a video ^> Send to ^> SubFix (fix subtitles)
echo      * or open SubFix from the Start menu / desktop and add videos
echo      * or in VLC while a movie plays: View ^> SubFix  (restart VLC once first)
echo.
pause
exit /b 0

:fail
echo.
echo    Installation did not finish. Scroll up for the error message.
pause
exit /b 1

rem ---- helpers: find a Python 3.10-3.13 that has Tkinter -------------------------------------
:findpy
set "PY="
for %%P in ("%LOCALAPPDATA%\Programs\Python\Python313\python.exe" "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" "%LOCALAPPDATA%\Programs\Python\Python310\python.exe" "%LOCALAPPDATA%\Python\pythoncore-3.13-64\python.exe" "%LOCALAPPDATA%\Python\pythoncore-3.12-64\python.exe" "%ProgramFiles%\Python313\python.exe" "%ProgramFiles%\Python312\python.exe" "%ProgramFiles%\Python311\python.exe" "%ProgramFiles%\Python310\python.exe") do call :trypath %%P
if defined PY goto :eof
for %%V in (3.13 3.12 3.11 3.10) do call :trypy %%V
goto :eof

:trypath
if defined PY goto :eof
if not exist "%~1" goto :eof
"%~1" -c "import tkinter" >nul 2>nul
if errorlevel 1 goto :eof
set "PY=%~1"
goto :eof

:trypy
if defined PY goto :eof
where py >nul 2>nul
if errorlevel 1 goto :eof
for /f "usebackq delims=" %%E in (`py -%1 -c "import sys, tkinter; print(sys.executable)" 2^>nul ^<nul`) do set "PY=%%E"
goto :eof
