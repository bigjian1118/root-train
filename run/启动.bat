@echo off
setlocal EnableExtensions
REM ============================================================
REM XinXinXR (Xinqing) - Start all services on a Windows host
REM Order: checks -> BGE-M3(8001) -> py-feat(8002)
REM        -> Flask(6007) -> Next.js(6006)
REM Prerequisites: app\.venv installed, local models downloaded,
REM                app\.env configured (see README chapter 3).
REM Stop all services with run\停止.bat.
REM ============================================================

set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
set "APP=%ROOT%\app"
set "WEB=%APP%\web"
set "PY=%APP%\.venv\Scripts\python.exe"
set "LOG=%APP%\logs"
set "EMBED_MODEL_PATH=%ROOT%\models\bge-m3"
set "TORCH_HOME=%ROOT%\models\pyfeat\torch_home"

if not exist "%LOG%" mkdir "%LOG%"

if not exist "%PY%" (
    echo [ERR] Python virtualenv not found: %PY%
    echo       Follow README chapter 3 to create app\.venv and install dependencies.
    pause & exit /b 1
)
if not exist "%APP%\.env" (
    echo [ERR] app\.env not found. Copy app\.env.example to app\.env and configure it.
    pause & exit /b 1
)
if not exist "%EMBED_MODEL_PATH%\" (
    echo [ERR] BGE-M3 model not found: %EMBED_MODEL_PATH%
    echo       Download BAAI/bge-m3 into models\bge-m3 first.
    pause & exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
    echo [ERR] Node.js / npm not found in PATH. Install Node.js 20 or later.
    pause & exit /b 1
)

powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort 5432 -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"
if errorlevel 1 (
    echo [ERR] PostgreSQL is not listening on 5432.
    echo       Start the PostgreSQL Windows service first, e.g.: net start postgresql-x64-16
    pause & exit /b 1
)

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 6006,6007,8001,8002 -State Listen -ErrorAction SilentlyContinue) { exit 1 }"
if errorlevel 1 (
    echo [ERR] Port 6006, 6007, 8001 or 8002 is already in use.
    echo       Run run\停止.bat first, then retry.
    pause & exit /b 1
)

if not exist "%WEB%\node_modules" (
    echo [1/3] Installing frontend dependencies...
    pushd "%WEB%"
    call npm install
    if errorlevel 1 (popd & echo [ERR] npm install failed & pause & exit /b 1)
    popd
)

set "BACKEND_URL=http://127.0.0.1:6007"
"%PY%" "%ROOT%\run\check_build.py" "%WEB%"
if errorlevel 1 (
    echo [2/3] Building frontend...
    pushd "%WEB%"
    call npm run build
    if errorlevel 1 (popd & echo [ERR] npm run build failed & pause & exit /b 1)
    popd
)

echo [3/3] Starting services in separate windows...
start "XQ-EMBED" /D "%APP%" cmd /k call "%PY%" embed_service.py
timeout /t 2 /nobreak >nul
start "XQ-PYFEAT" /D "%APP%" cmd /k call "%PY%" pyfeat_gateway.py
timeout /t 1 /nobreak >nul
start "XQ-API" /D "%APP%" cmd /k call "%PY%" run_server.py
timeout /t 1 /nobreak >nul
start "XQ-WEB" /D "%WEB%" cmd /k call npx next start -p 6006

echo.
echo ============================================================
echo  Services launched:
echo    BGE-M3  : http://127.0.0.1:8001  (first load 1-5 min)
echo    py-feat : http://127.0.0.1:8002  (detector loads on first use)
echo    Flask   : http://127.0.0.1:6007
echo    Web     : http://localhost:6006
echo  Keep the service windows open. Run run\停止.bat to stop.
echo  Optional HTTPS proxy (LAN camera): python run\make_cert.py ^&^& node run\https_proxy.js
echo ============================================================
pause
exit /b 0