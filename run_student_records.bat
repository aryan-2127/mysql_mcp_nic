@echo off
setlocal
cd /d "%~dp0"

set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
if not exist "%PYTHON_EXE%" (
    echo The project virtual environment was not found:
    echo   %PYTHON_EXE%
    echo Create it and install requirements.txt before running this launcher.
    pause
    exit /b 1
)

where ollama >nul 2>&1
if errorlevel 1 (
    echo Ollama was not found on PATH. Install or add Ollama to PATH, then run this file again.
    pause
    exit /b 1
)

ollama list >nul 2>&1
if errorlevel 1 (
    echo Starting the local Ollama service...
    start "Student Records - Ollama" /min cmd /k "ollama serve"
    call :wait_for_ollama
    if errorlevel 1 (
        echo Ollama did not become ready within 20 seconds.
        echo Check the Ollama window, then run this file again.
        pause
        exit /b 1
    )
)

:ollama_ready
ollama list | findstr /I /C:"qwen2.5:3b" >nul
if errorlevel 1 (
    echo The required model qwen2.5:3b is not installed.
    echo Install it with: ollama pull qwen2.5:3b
    pause
    exit /b 1
)

set "PORT=8080"
netstat -ano | findstr /C:":8080" | findstr /C:"LISTENING" >nul
if not errorlevel 1 (
    echo Port 8080 is already in use. Close the existing Student Records server
    echo with Ctrl+C in its terminal, then run this file again.
    echo The app always uses http://127.0.0.1:8080/
    pause
    exit /b 1
)

set "WEB_PORT=%PORT%"
echo Starting the Student Records app on port %PORT%...
start "Student Records app" "%PYTHON_EXE%" "%~dp0web_app.py"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:%PORT%"
echo The app is running. Enter your MySQL connection details in the website.
echo Close the Student Records app window to stop the web server.
endlocal
exit /b 0

:wait_for_ollama
for /L %%i in (1,1,20) do (
    timeout /t 1 /nobreak >nul
    ollama list >nul 2>&1
    if not errorlevel 1 exit /b 0
)
exit /b 1
