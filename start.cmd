@echo off
chcp 65001 >nul
REM ================================================================
REM  GLM Captcha OCR - Service launcher (Windows)
REM  Double-click to run. First run: install_requirements.cmd
REM ================================================================

setlocal

cd /d "%~dp0"

if not exist "captcha_server.py" (
    echo [ERROR] captcha_server.py not found.
    echo Please keep this file in the SAME folder as captcha_server.py
    echo.
    pause
    exit /b 1
)

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found.
    echo Please run install_requirements.cmd first, or install Python 3.8+:
    echo   https://www.python.org/downloads/
    pause
    exit /b 1
)

REM Optional: check dependencies installed
python -c "import ddddocr, fastapi, uvicorn" >nul 2>&1
if errorlevel 1 (
    echo [WARN] Required packages not fully installed.
    echo         Auto-running install_requirements.cmd ...
    echo.
    call "%~dp0install_requirements.cmd"
    if errorlevel 1 (
        echo [ERROR] Install failed. Service not started.
        pause
        exit /b 1
    )
)

echo.
echo ============================================================
echo   Starting GLM Captcha OCR Service
echo   Listening: http://127.0.0.1:8765
echo   Health:    http://127.0.0.1:8765/health
echo   Press Ctrl+C to stop
echo ============================================================
echo.
echo Tip: Open Tampermonkey menu ^> "Check OCR service" (or F11) to verify.
echo.

python captcha_server.py

echo.
echo Service stopped.
pause
endlocal
