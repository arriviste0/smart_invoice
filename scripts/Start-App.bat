@echo off
title Vyapar Sathi - Local Server
where node >nul 2>&1
if %errorlevel%==0 (
    node "%~dp0server.js"
) else if exist "%~dp0..\release\Vyapar-Sathi-v2.1.0.exe" (
    start "" "%~dp0..\release\Vyapar-Sathi-v2.1.0.exe"
) else (
    start "" "%~dp0..\web\index.html"
)
pause

