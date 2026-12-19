@echo off
title Elytrum MC panel
cd /d "%~dp0"

set NODE=
where node >nul 2>nul && node -e "process.exit(+process.versions.node.split('.')[0]>=22?0:1)" && set NODE=node
if not defined NODE if exist "runtime\node.exe" set NODE=runtime\node.exe

if not defined NODE (
  echo [1/2] Node.js 22+ not found. Downloading portable Node.js, about 30 MB...
  powershell -NoProfile -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://nodejs.org/dist/v22.11.0/node-v22.11.0-win-x64.zip' -OutFile node.zip; Expand-Archive node.zip -DestinationPath runtime_tmp -Force; Move-Item 'runtime_tmp\node-v22.11.0-win-x64' runtime -Force; Remove-Item node.zip,runtime_tmp -Recurse -Force"
  if not exist "runtime\node.exe" (
    echo Could not download Node.js. Check your internet and run this file again.
    pause
    exit /b 1
  )
  set NODE=runtime\node.exe
)

if not exist "cloudflared.exe" (
  echo [2/2] Downloading cloudflared, it gives the public HTTPS link...
  powershell -NoProfile -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile cloudflared.exe"
)

if not exist "data" mkdir data
echo.
echo ===== Opening ports 8080 and 80 =====
net session >nul 2>&1
if errorlevel 1 (
  echo WARNING: run this file as Administrator, or the PC firewall port will not be opened.
) else (
  netsh advfirewall firewall show rule name="Elytrum panel" >nul 2>&1
  if errorlevel 1 netsh advfirewall firewall add rule name="Elytrum panel" dir=in action=allow protocol=TCP localport=8080,80 profile=any >nul 2>&1
  echo PC firewall: port 8080 is open.
)
echo Router: the panel opens the port by itself through UPnP, watch the lines below.
echo.

if exist "data\cloudflare.json" goto run
if exist "data\cf-skip.txt" goto run
echo ===== Site on your domain https://elytrummc.store with Cloudflare, free =====
echo Needs the domain added to Cloudflare. The ports above are opened in any case.
set CFANS=
set /p CFANS=Connect Cloudflare now? y/n: 
if /i not "%CFANS%"=="y" (
  echo skip>data\cf-skip.txt
  echo OK, skipped. To be asked again, delete the file data\cf-skip.txt
  goto run
)
set CFHOST=elytrummc.store
echo.
echo ===== Site on your domain: https://%CFHOST% =====
nslookup -type=NS %CFHOST% 8.8.8.8 2>nul | findstr /i "cloudflare" >nul
if errorlevel 1 (
  echo.
  echo The domain %CFHOST% is not connected to Cloudflare yet. Do this once:
  echo   1. Open https://dash.cloudflare.com and sign up, it is free.
  echo   2. Click "Add a domain", type %CFHOST% and choose the Free plan.
  echo   3. Cloudflare shows two addresses like name.ns.cloudflare.com. Copy both.
  echo   4. On the site where you bought the domain, replace the NS servers with these two.
  echo   5. Wait from 10 minutes to a few hours, then run this file again.
  echo The panel starts now anyway, and the link on your domain will be set up next run.
  echo.
  pause
  goto run
)
if not exist "%USERPROFILE%\.cloudflared\cert.pem" (
  echo A browser will open. Log in to Cloudflare, choose %CFHOST% and press Authorize.
  cloudflared.exe tunnel login
)
if not exist "%USERPROFILE%\.cloudflared\cert.pem" (
  echo Cloudflare login was not completed. Run this file again to retry.
  pause
  goto run
)
cloudflared.exe tunnel create elytrum-panel >nul 2>nul
cloudflared.exe tunnel route dns -f elytrum-panel %CFHOST%
if errorlevel 1 (
  echo Could not link the domain. Run this file again, or check that %CFHOST% is Active in Cloudflare.
  pause
  goto run
)
if not exist data mkdir data
>data\cloudflare.json echo {"domain":"%CFHOST%","name":"elytrum-panel"}
echo Done. The site will open at https://%CFHOST%
echo.

:run
"%NODE%" server.js
echo.
echo Panel stopped. Restart in 5 seconds. Close this window to exit.
timeout /t 5 >nul
goto run
