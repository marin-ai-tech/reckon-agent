@echo off
setlocal
set "ROOT=%~dp0."
set "VER={{VERSION}}"
set "WORK=%TEMP%\reckon-uninstall-%RANDOM%"
mkdir "%WORK%"
copy /Y "%ROOT%\versions\%VER%\node\node.exe" "%WORK%\node.exe" >nul
xcopy /E /I /Y "%ROOT%\versions\%VER%\program\installer" "%WORK%\installer" >nul
"%WORK%\node.exe" "%WORK%\installer\uninstall.mjs" --root "%ROOT%" --keep-launcher %*
set "EC=%ERRORLEVEL%"
rmdir /S /Q "%WORK%" 2>nul
echo.
pause
rem The last command removes this file; (goto) lets cmd.exe leave it before del runs.
(goto) 2>nul & del "%~f0" & exit /b %EC%
