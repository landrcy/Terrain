cmake_minimum_required(VERSION 3.16)
project(InfiniteDirtWorld LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(InfiniteDirtWorld WIN32 main.cpp)
target_compile_options(InfiniteDirtWorld PRIVATE $<$<CXX_COMPILER_ID:GNU,Clang>:-O3 -Wall -Wextra>)
target_link_libraries(InfiniteDirtWorld PRIVATE gdi32 user32 kernel32)
