@echo off
setlocal EnableExtensions
REM ============================================================
REM Xinqing Portable - Start all services
REM Order: junctions -> PostgreSQL -> embed(8001) -> pyfeat(8002)
REM        -> Flask(6007) -> Next(6006) -> HTTPS(8443)
REM Model services load in the background; first AI request may take minutes.
REM Logs: app\logs\*.log   Keep this window open while using the app.
REM Stop all services with 停止.bat.
REM ============================================================

REM 可选参数 /nopause：供非交互调用（自动化脚本）跳过结尾暂停
set "NO_PAUSE=0"
if /i "%~1"=="/nopause" set "NO_PAUSE=1"

set "ROOT=%~dp0.."
set "APP=%ROOT%\app"
set "LOG=%APP%\logs"
set "LINKROOT=%LOCALAPPDATA%\xinqing-pg"
set "PGBIN=%LINKROOT%\pg\bin"
set "PGDATA_LINK=%LINKROOT%\pgdata"
set "VENV_PY=%ROOT%\runtime\venv\Scripts\python.exe"
set "NODE_EXE=%ROOT%\runtime\node\node.exe"
REM 模型服务离线运行：embed 不访问网络，py-feat 使用随包模型
set "HF_HUB_OFFLINE=1"
set "TRANSFORMERS_OFFLINE=1"
set "TORCH_HOME=%ROOT%\models\pyfeat\torch_home"
set "EMBED_MODEL_PATH=%ROOT%\models\bge-m3"

if not exist "%LOG%" mkdir "%LOG%"
if not exist "%VENV_PY%" (
    echo [ERR] runtime\venv not found. Wait for environment setup, then retry.
    call :do_pause & exit /b 1
)

REM ---- Guard: dev-mode windows (XQ-WEB-DEV / XQ-API-DEV) hold 6006/6007 and
REM      next dev overwrites .next, so production start must not run alongside.
"%VENV_PY%" -c "import socket,sys;sys.exit(1 if any(socket.socket().connect_ex(('127.0.0.1',p))==0 for p in (6006,6007)) else 0)" 2>nul
if errorlevel 1 (
    echo [ERR] Port 6006 or 6007 is already in use.
    echo       If DEV mode is running, close the "XQ-WEB-DEV" and
    echo       "XQ-API-DEV" windows first ^(or run stop-batch^), then retry.
    call :do_pause & exit /b 1
)

REM ---- Self-heal: pyvenv.cfg records absolute paths of the machine that built
REM      the venv, so moving/unzipping this package elsewhere breaks python.exe
REM      (symptom: "No Python at C:\Users\..."). Rewrite it to the current path.
REM      用 runtime\python 直接改写配置：避免 cmd 在含括号的路径上解析重定向块出错。
"%VENV_PY%" -c "import sys" >nul 2>&1
if not errorlevel 1 goto :venv_ready
for %%I in ("%ROOT%") do set "ROOTABS=%%~fI"
if not exist "%ROOTABS%\runtime\python\python.exe" goto :venv_no_base
echo [FIX] runtime\venv\pyvenv.cfg uses a stale path - repairing...
"%ROOTABS%\runtime\python\python.exe" -c "import pathlib,sys;r=pathlib.Path(sys.argv[1]);b=r/'runtime'/'python';c=r/'runtime'/'venv'/'pyvenv.cfg';c.write_text('home = '+str(b)+chr(10)+'include-system-site-packages = false'+chr(10)+'executable = '+str(b/'python.exe')+chr(10),encoding='utf-8')" "%ROOTABS%"
"%VENV_PY%" -c "import sys" >nul 2>&1
if not errorlevel 1 goto :venv_ready
echo [ERR] runtime\venv is broken. Delete runtime\venv and rebuild it.
call :do_pause & exit /b 1
:venv_no_base
echo [ERR] runtime\python missing - cannot repair runtime\venv.
call :do_pause & exit /b 1
:venv_ready

echo [1/7] Prepare ASCII junction paths...
if not exist "%LINKROOT%" mkdir "%LINKROOT%"
if not exist "%ROOT%\runtime\postgres\bin\pg_ctl.exe" (
    echo [ERR] runtime\postgres not found. This portable package is incomplete.
    call :do_pause & exit /b 1
)
if not exist "%ROOT%\data\pgdata\PG_VERSION" (
    echo [ERR] Database data not found. This portable package is incomplete.
    call :do_pause & exit /b 1
)
if exist "%PGDATA_LINK%" rmdir "%PGDATA_LINK%"
if exist "%LINKROOT%\pg" rmdir "%LINKROOT%\pg"
mklink /J "%LINKROOT%\pg" "%ROOT%\runtime\postgres" >nul
if not exist "%LINKROOT%\pg\bin\pg_ctl.exe" (
    echo [ERR] Failed to create junction for PostgreSQL runtime.
    echo       Check permissions on "%LINKROOT%" or run as the same user.
    call :do_pause & exit /b 1
)
mklink /J "%PGDATA_LINK%" "%ROOT%\data\pgdata" >nul
if not exist "%PGDATA_LINK%\PG_VERSION" (
    echo [ERR] Failed to create junction for PostgreSQL data directory.
    echo       Check permissions on "%LINKROOT%" or run as the same user.
    call :do_pause & exit /b 1
)

echo [2/7] Ensure PostgreSQL...
REM 先探测端口：服务已在监听时不再二次启动（pg_ctl status 对残留 pid 会误判）
call :port_open 5432
if not errorlevel 1 (
    echo       PostgreSQL already running - skip
) else (
    REM 端口未监听但存在 postmaster.pid：属于异常退出后的残留文件，清理后再启动
    if exist "%PGDATA_LINK%\postmaster.pid" (
        echo       [FIX] Removing stale postmaster.pid...
        del /f /q "%PGDATA_LINK%\postmaster.pid" >nul 2>&1
    )
    "%PGBIN%\pg_ctl.exe" -D "%PGDATA_LINK%" -o "-p 5432" -l "%LOG%\pg.log" -w -t 60 start
    if errorlevel 1 goto :fail_pg
    call :wait_port 5432 15 postgresql
    if errorlevel 1 goto :fail_pg
)

echo [3/7] Start embed service (BGE-M3 CPU, :8001)...
call :port_open 8001
if not errorlevel 1 (
    echo       already running - skip
) else (
    pushd "%APP%"
    start "XQ-EMBED" /MIN cmd /c ""%VENV_PY%" embed_service.py >> "%LOG%\embed.log" 2>&1"
    popd
    call :wait_port 8001 3 embed-service
    if errorlevel 1 echo       [INFO] model is loading in background; AI features may be slow at first.
)

echo [4/7] Start py-feat gateway (:8002)...
call :port_open 8002
if not errorlevel 1 (
    echo       already running - skip
) else (
    pushd "%APP%"
    start "XQ-GATEWAY" /MIN cmd /c ""%VENV_PY%" pyfeat_gateway.py >> "%LOG%\gateway.log" 2>&1"
    popd
    call :wait_port 8002 3 pyfeat-gateway
    if errorlevel 1 echo       [INFO] model is loading in background; face analysis may be slow at first.
)

echo [5/7] Start Flask API (:6007)...
set "PORT=6007"
set "HOST=127.0.0.1"
set "UPLOAD_DIR=%APP%\uploads"
pushd "%APP%"
start "XQ-API" /MIN cmd /c ""%VENV_PY%" run_server.py >> "%LOG%\api.log" 2>&1"
popd
call :wait_port 6007 120 flask-api
if errorlevel 1 goto :fail_api

echo [6/7] Start web frontend (:6006)...
pushd "%APP%\web"
REM ---- Auto-build when .next/BUILD_ID is missing or older than sources.
"%VENV_PY%" "%ROOT%\run\check_build.py" "%APP%\web"
if not errorlevel 1 (
    echo       [OK] production build is up to date
) else (
    echo       [BUILD] sources changed or no build found - running next build...
    echo       ^(first time may take a few minutes, please wait^)
    "%NODE_EXE%" node_modules\next\dist\bin\next build >> "%LOG%\web.log" 2>&1
    if errorlevel 1 goto :fail_build
)
set "BACKEND_URL=http://127.0.0.1:6007"
start "XQ-WEB" /MIN cmd /c ""%NODE_EXE%" node_modules\next\dist\bin\next start -p 6006 >> "%LOG%\web.log" 2>&1"
popd
call :wait_port 6006 90 web-frontend
if errorlevel 1 goto :fail_web

REM HTTPS proxy: browsers only expose camera API over https/localhost,
REM so LAN visitors must enter through https://<LAN-IP>:8443.
echo [7/7] Start HTTPS proxy for LAN camera access (:8443)...
"%VENV_PY%" "%ROOT%\run\make_cert.py" >> "%LOG%\https.log" 2>&1
pushd "%ROOT%\run"
start "XQ-HTTPS" /MIN cmd /c ""%NODE_EXE%" https_proxy.js >> "%LOG%\https.log" 2>&1"
popd
call :wait_port 8443 30 https-proxy
if errorlevel 1 echo       [WARN] HTTPS proxy not ready, LAN visitors cannot use camera.

echo.
echo ============================================================
echo  [OK] All services started.
echo      Open in browser:  http://localhost:6006
echo      LAN access:       http://YOUR-PC-IP:6006  (allow 6006 in firewall)
echo      LAN with camera:  https://YOUR-PC-IP:8443 (allow 8443; accept cert warning once)
echo      Find local IP:    run  ipconfig  in a cmd window
echo      Keep this window open; run 停止.bat to shut down.
echo      Model services load in the background; first AI material or
echo      video analysis may take 1-5 minutes.
echo ============================================================
call :do_pause
exit /b 0

:fail_pg
echo [ERR] PostgreSQL failed to start. See %LOG%\pg.log
if exist "%LOG%\pg.log" (
    echo       ---- last lines of pg.log ----
    powershell -NoProfile -Command "Get-Content -LiteralPath '%LOG%\pg.log' -Tail 8 -ErrorAction SilentlyContinue" 2>nul
)
goto :end_fail
:fail_build
popd
echo [ERR] next build failed. See %LOG%\web.log
goto :end_fail
:fail_api
echo [ERR] Flask API failed to start. See %LOG%\api.log
goto :end_fail
:fail_web
echo [ERR] Web frontend failed to start. See %LOG%\web.log
goto :end_fail
:end_fail
call :do_pause
exit /b 1

REM ---- 交互模式暂停，/nopause 时直接返回 ----
:do_pause
if "%NO_PAUSE%"=="0" pause
exit /b 0

REM ---- probe: exit 0 when port is already listening ----
:port_open
"%VENV_PY%" -c "import socket,sys;s=socket.socket();s.settimeout(1);sys.exit(0 if s.connect_ex(('127.0.0.1',%1))==0 else 1)" 2>nul
exit /b %errorlevel%

REM ---- port readiness probe: %1=port %2=timeout-sec %3=name ----
:wait_port
set "_I=0"
:wp_loop
"%VENV_PY%" -c "import socket,sys;s=socket.socket();s.settimeout(1);sys.exit(0 if s.connect_ex(('127.0.0.1',%1))==0 else 1)" 2>nul
if not errorlevel 1 (
    echo       [OK] %3 ready on :%1
    exit /b 0
)
set /a _I+=1
if %_I% geq %2 (
    echo       [ERR] %3 not ready on :%1 within %2s
    exit /b 1
)
REM 用 ping 延时代替 timeout：非交互终端下 timeout 会报 Input redirection is not supported
ping -n 2 127.0.0.1 >nul
goto wp_loop
