@echo off
setlocal
chcp 65001 >nul
rem Patch one DSH session log with a subagent/model-selection-policy event.
rem Usage: drag a session.v4.jsonl.zstd file onto this bat, or:
rem   patch-subagent.bat <session.v4.jsonl.zstd> [provider/model,...]

if "%~1"=="" (
  echo Drag a session.v4.jsonl.zstd file onto this bat,
  echo or run: patch-subagent.bat ^<session.v4.jsonl.zstd^> [provider/model,...]
  echo.
  echo Example:
  echo   patch-subagent.bat "C:\Users\you\.dsh\sessions\ws\session-xxx\session.v4.jsonl.zstd" llama/qwen3.5-9b
  echo.
  pause
  exit /b 1
)

if not exist "%~1" (
  echo File not found: %~1
  pause
  exit /b 1
)

rem DSH must be fully closed: while it runs it keeps appending events and the
rem seq numbers would collide. If detecting the process fails we stop too,
rem because patching a live log is the unsafe direction.
powershell -NoProfile -Command "if (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }"
if errorlevel 1 goto :dsh_running

rem Fixed ASCII filename: a stray .mjs next to this bat must never be picked up.
set "SCRIPT=%~dp0patch-subagent-policy.mjs"
if not exist "%SCRIPT%" (
  echo [X] Missing patch-subagent-policy.mjs next to this bat.
  pause
  exit /b 1
)

rem Model list is optional: when empty, the script reads allowedModels
rem from the local DSH profile.
set "MODELS=%~2"

rem Pick node: NODE_EXE env var, then PATH, then DSH's bundled runtime
rem (find-node.ps1 checks the registry and common install directories).
set "NODE=%NODE_EXE%"
if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)
if not defined NODE if exist "%~dp0find-node.ps1" (
  for /f "delims=" %%I in ('powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0find-node.ps1" 2^>nul') do set "NODE=%%I"
)
if not defined NODE (
  echo [X] node.exe not found.
  echo     Install Node.js 22.15+, or set NODE_EXE to its full path.
  echo     Example: set NODE_EXE=^<DSH install dir^>\resources\runtime\primary-runtime\dependencies\node\bin\node.exe
  pause
  exit /b 1
)

rem Back up the session log before touching it.
set "BAK=%~1.bak"
if exist "%BAK%" set "BAK=%~1.bak2"
if exist "%BAK%" set "BAK=%~1.bak3"
copy /y "%~1" "%BAK%" >nul
if errorlevel 1 (
  echo [X] Backup failed, nothing changed.
  pause
  exit /b 1
)
echo [1/2] Backup: %BAK%
echo [2/2] Patching with: %SCRIPT%
if "%MODELS%"=="" (echo       Models: auto from DSH config) else (echo       Models: %MODELS%)

"%NODE%" "%SCRIPT%" "%~1" "%MODELS%"
if errorlevel 1 (
  echo [X] Patch script failed. Restore from the backup if needed.
  pause
  exit /b 1
)

echo.
echo Done. Now start DSH again so the session reloads.
pause
exit /b 0

:dsh_running
echo [X] DeepSeek Harness is still running ^(or cannot be checked^).
echo     Fully quit it first ^(tray icon too^), then run this again.
pause
exit /b 1
