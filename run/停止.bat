@echo off
setlocal EnableExtensions
REM ============================================================
REM XinXinXR (Xinqing) - Stop application services
REM Stops embed(8001) / pyfeat(8002) / Flask(6007) / Next(6006)
REM / HTTPS(8443). The PostgreSQL Windows service is left running.
REM ============================================================

echo [1/2] Stopping XinXinXR application services...
taskkill /FI "WINDOWTITLE eq XQ-*" /T /F >nul 2>&1
powershell -NoProfile -Command "foreach ($port in 8001,8002,6006,6007,8443) { Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }"
echo       done.

echo [2/2] PostgreSQL Windows service is left running for the next start.
echo.
echo ============================================================
echo  [OK] All application services stopped.
echo ============================================================
pause
exit /b 0