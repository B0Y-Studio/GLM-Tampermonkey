@echo off
chcp 65001 >nul
REM ================================================================
REM  GLM Captcha OCR - First-time install (Windows)
REM  Double-click to run. Auto pip-installs all deps.
REM  Mirror: Tsinghua (faster in mainland China)
REM ================================================================

setlocal

echo.
echo ============================================================
echo   GLM Captcha OCR Service - First-time Install
echo ============================================================
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found. Please install Python 3.8+:
    echo   https://www.python.org/downloads/
    echo   IMPORTANT: Check "Add Python to PATH" during install
    echo.
    pause
    exit /b 1
)

echo [OK] Python found:
python --version
echo.

echo [1/2] Upgrading pip...
python -m pip install --upgrade pip -i https://pypi.tuna.tsinghua.edu.cn/simple --quiet
if errorlevel 1 (
    echo [WARN] pip upgrade failed, continuing anyway...
)
echo.

echo [2/2] Installing dependencies (first run: 1-3 min, includes ddddocr model download)...
echo        Mirror: Tsinghua. To use default PyPI, edit this file.
echo.
python -m pip install -r "%~dp0requirements.txt" -i https://pypi.tuna.tsinghua.edu.cn/simple
if errorlevel 1 (
    echo.
    echo [ERROR] Install failed. Please check network or run manually:
    echo   pip install -r requirements.txt
    echo.
    echo If Tsinghua mirror is unreachable, try:
    echo   pip install -r requirements.txt -i https://pypi.org/simple
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   [OK] Install complete! You can now run start.cmd
echo ============================================================
echo.
echo Quick test:
echo   python -c "import ddddocr; print('ddddocr OK')"
echo.
pause
endlocal
