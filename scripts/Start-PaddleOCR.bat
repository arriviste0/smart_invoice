@echo off
title Vyapar Sathi - Local PaddleOCR Server
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo Python 3 is required to run the local PaddleOCR server.
    pause
    exit /b 1
)
python -c "import paddleocr" >nul 2>&1
if %errorlevel% neq 0 (
    echo Installing PaddleOCR dependencies...
    python -m pip install -r "%~dp0..\ocr\requirements.txt"
)
python "%~dp0..\ocr\paddle_server.py"
pause
