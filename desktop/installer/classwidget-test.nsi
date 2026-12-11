; Separate per-user test installation. Never stop/delete the original Vitrine.
Unicode true
!include "MUI2.nsh"
!ifndef SOURCE_DIR
!define SOURCE_DIR "..\dist\ClassWidgetDesktop-Test"
!endif
!ifndef OUTPUT_DIR
!define OUTPUT_DIR "..\dist"
!endif
Name "ClassWidget Desktop · Classroom Lock Test"
OutFile "${OUTPUT_DIR}\ClassWidgetDesktop-ClassroomLock-Test-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\ClassWidgetDesktop-Test"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "..\assets\icon\vitrine.ico"
!define MUI_UNICON "..\assets\icon\vitrine.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\ClassWidgetDesktop.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Function .onInit
  FindWindow $0 "ClassWidgetDesktopHost"
  StrCmp $0 0 done
  MessageBox MB_OK "请先管理员解锁并正常退出 ClassWidget Desktop，再安装测试版。"
  Abort
  done:
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  File "${SOURCE_DIR}\ClassWidgetDesktop.exe"
  File "${SOURCE_DIR}\LICENSE-Vitrine.txt"
  File "${SOURCE_DIR}\README-测试说明.txt"
  File "${SOURCE_DIR}\恢复管理员密码.ps1"
  SetOutPath "$INSTDIR\packs"
  File "${SOURCE_DIR}\packs\*.vitrine"
  SetOutPath "$INSTDIR"
  CreateShortcut "$DESKTOP\ClassWidget Desktop 测试版.lnk" "$INSTDIR\ClassWidgetDesktop.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidgetDesktop-Test" "DisplayName" "ClassWidget Desktop Classroom Lock Test"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidgetDesktop-Test" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteUninstaller "$INSTDIR\Uninstall.exe"
SectionEnd
Function un.onInit
  FindWindow $0 "ClassWidgetDesktopHost"
  StrCmp $0 0 done
  MessageBox MB_OK "请先管理员解锁并正常退出 ClassWidget Desktop，再卸载。"
  Abort
  done:
FunctionEnd
Section "Uninstall"
  Delete "$DESKTOP\ClassWidget Desktop 测试版.lnk"
  Delete "$INSTDIR\ClassWidgetDesktop.exe"
  Delete "$INSTDIR\LICENSE-Vitrine.txt"
  Delete "$INSTDIR\README-测试说明.txt"
  Delete "$INSTDIR\恢复管理员密码.ps1"
  Delete "$INSTDIR\packs\school-calendar-0.2.2.vitrine"
  Delete "$INSTDIR\packs\countdown-0.2.2.vitrine"
  Delete "$INSTDIR\packs\schedule-0.2.4.vitrine"
  RMDir "$INSTDIR\packs"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidgetDesktop-Test"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClassWidgetDesktop"
  ; Preserve the private user profile, widgets and all original Vitrine data.
SectionEnd
