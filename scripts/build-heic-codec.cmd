@echo off
setlocal
pushd "%ProgramFiles(x86)%\Microsoft Visual Studio\Installer" || exit /b 1
for /f "usebackq tokens=*" %%v in (`vswhere.exe -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "CW_VS=%%v"
popd
if not defined CW_VS (
  echo Missing Visual Studio x64 C++ tools.
  exit /b 1
)
echo Building HEIC decoder with "%CW_VS%"
call "%CW_VS%\Common7\Tools\VsDevCmd.bat" -arch=x64 -host_arch=x64
if errorlevel 1 exit /b 1
pushd "%~dp0"
for %%i in (libheif libde265 libjpeg-turbo) do if not exist "%%i.tar.gz" exit /b 1
if not exist libheif-1.23.2 tar -xf libheif.tar.gz
if not exist libde265-1.1.1 tar -xf libde265.tar.gz
if not exist libjpeg-turbo-3.1.4.1 tar -xf libjpeg-turbo.tar.gz
set "DEST=%CD%\prefix"
set "FLAGS=-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"
cmake -S libjpeg-turbo-3.1.4.1 -B jpeg-build %FLAGS% "-DCMAKE_INSTALL_PREFIX=%DEST%" -DWITH_SIMD=OFF -DENABLE_STATIC=ON -DENABLE_SHARED=OFF -DWITH_TURBOJPEG=OFF -DWITH_CRT_DLL=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF || exit /b 1
cmake --build jpeg-build --target install -j 3 || exit /b 1
cmake -S libde265-1.1.1 -B de-build %FLAGS% "-DCMAKE_INSTALL_PREFIX=%DEST%" -DENABLE_DECODER=OFF -DENABLE_SDL=OFF -DENABLE_AVX512=OFF -DENABLE_AVX2=OFF || exit /b 1
cmake --build de-build --target install -j 3 || exit /b 1
cmake -S libheif-1.23.2 -B heif-build %FLAGS% "-DCMAKE_PREFIX_PATH=%DEST%" "-DCMAKE_INSTALL_PREFIX=%DEST%" "-DJPEG_LIBRARY_RELEASE=%DEST%\lib\jpeg-static.lib" -DWITH_LIBDE265=ON -DWITH_LIBDE265_PLUGIN=OFF -DWITH_X265=OFF -DWITH_X264=OFF -DWITH_OpenH264_DECODER=OFF -DWITH_AOM_DECODER=OFF -DWITH_AOM_ENCODER=OFF -DWITH_LIBSHARPYUV=OFF -DWITH_GDK_PIXBUF=OFF -DENABLE_PLUGIN_LOADING=OFF -DBUILD_TESTING=OFF -DBUILD_DOCUMENTATION=OFF -DWITH_EXAMPLE_HEIF_VIEW=OFF -DWITH_EXAMPLE_HEIF_THUMB=OFF -DCMAKE_DISABLE_FIND_PACKAGE_PNG=TRUE -DCMAKE_DISABLE_FIND_PACKAGE_TIFF=TRUE || exit /b 1
cmake --build heif-build --target heif-dec -j 3 || exit /b 1
copy /Y heif-build\examples\heif-dec.exe prefix\bin\heif-convert.exe || exit /b 1
copy /Y heif-build\libheif\heif.dll prefix\bin\heif.dll || exit /b 1
prefix\bin\heif-convert.exe --list-decoders || exit /b 1
popd
endlocal
