@echo off
echo ============================================
echo  Bluvo Assistant - Setup
echo ============================================
echo.

REM Activate venv
call .venv\Scripts\activate.bat

echo [1/2] Installing Python dependencies...
pip install huggingface_hub fastapi "uvicorn[standard]" aiosqlite python-dotenv python-multipart httpx beautifulsoup4 --quiet

echo.
echo [2/2] Setup complete!
echo.
echo Before starting, set GROQ_API_KEY in your environment or .env file.
echo Optional: set GROQ_MODEL, for example llama-3.1-8b-instant or qwen/qwen3-32b
echo.
echo To start the assistant:
echo   Run start.bat
echo.
echo To load the extension in Chrome:
echo   1. Open chrome://extensions
echo   2. Enable Developer mode
echo   3. Click "Load unpacked"
echo   4. Select the "extension" folder
echo.
pause
