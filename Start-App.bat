@echo off
title Invoice Management & Client CRM Server
set ELECTRON_RUN_AS_NODE=1
set NODE_EXE=C:\Users\10meh\AppData\Local\Programs\Antigravity IDE\Antigravity IDE.exe

if exist "%NODE_EXE%" (
    "%NODE_EXE%" "%~dp0server.js"
) else (
    start "" "%~dp0index.html"
)
pause

