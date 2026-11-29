@echo off
rem Runs scripts\windows-smoke.sh with the bash that ships with Git for Windows,
rem so the smoke test can be started from PowerShell or cmd instead of Git Bash.
rem This file is ASCII on purpose: cmd reads batch files in the console's code page.
setlocal
set "BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%ProgramFiles(x86)%\Git\bin\bash.exe"
if not exist "%BASH%" set "BASH=%LOCALAPPDATA%\Programs\Git\bin\bash.exe"
rem Git installed somewhere else: take the bash that sits next to whichever git.exe is on PATH
if not exist "%BASH%" for /f "delims=" %%i in ('where git.exe 2^>nul') do if exist "%%~dpi..\bin\bash.exe" set "BASH=%%~dpi..\bin\bash.exe"
if not exist "%BASH%" (
  echo Git Bash not found. Install Git for Windows, or run scripts\windows-smoke.sh from Git Bash.
  exit /b 1
)
rem The script prints UTF-8: switch the console to UTF-8 for the run and restore the code page afterwards
for /f "tokens=2 delims=:" %%i in ('chcp') do set "OLDCP=%%i"
set "OLDCP=%OLDCP: =%"
chcp 65001 >nul
"%BASH%" "%~dp0windows-smoke.sh" %*
set "RC=%ERRORLEVEL%"
if defined OLDCP chcp %OLDCP% >nul
exit /b %RC%
