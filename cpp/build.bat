@echo off
setlocal
cd /d "%~dp0"
clang++ -std=c++20 -O3 -ffast-math -Wall -Wextra -mwindows main.cpp -o InfiniteDirtWorld.exe -lgdi32 -luser32 -lkernel32
if errorlevel 1 (
  echo Build failed!
  exit /b 1
)
echo Built InfiniteDirtWorld.exe successfully!
