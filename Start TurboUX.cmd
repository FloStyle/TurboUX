@echo off
setlocal
set "TURBOUI_APP_ROOT=%~dp0release\TurboUX\app"
if not defined TURBOUI_DATA_ROOT set "TURBOUI_DATA_ROOT=%~dp0..\TurboUX-data"
"%~dp0release\TurboUX\TurboUX.exe" %*
