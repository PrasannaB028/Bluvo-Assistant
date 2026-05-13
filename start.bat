@echo off
echo ============================================
echo  Bluvo Assistant Backend
echo ============================================
echo.

REM Activate venv
call .venv\Scripts\activate.bat

if "%GEMINI_API_KEY%"=="" (
    echo GEMINI_API_KEY is not set.
    echo Set it in your .env file before starting the backend.
    echo.
)

echo Starting backend at http://127.0.0.1:8000
echo.
echo  Open in your browser: http://127.0.0.1:8000
echo  (Bluvo Assistant web UI — FASTag Search + Chat)
echo.
echo Press Ctrl+C to stop.
echo.

cd backend
python main.py
