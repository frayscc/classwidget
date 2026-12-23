; ClassWidget per-user installation; keeps the Phase 05 private profile unchanged.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
Var AutoUpdate
Var StagedExe
!ifndef SOURCE_DIR
!define SOURCE_DIR "..\dist\ClassWidget-0.11.2"
!endif
!ifndef OUTPUT_DIR
!define OUTPUT_DIR "..\dist"
!endif
Name "ClassWidget"
OutFile "${OUTPUT_DIR}\ClassWidget-0.11.2-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\ClassWidget"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "0.11.2.0"
VIAddVersionKey "ProductName" "ClassWidget"
VIAddVersionKey "FileDescription" "ClassWidget installer"
VIAddVersionKey /LANG=1033 "ClassWidgetUpdate" "AutoInstall/1"
VIAddVersionKey "FileVersion" "0.11.2"
VIAddVersionKey "LegalCopyright" "ClassWidget contributors; based on Vitrine (MIT)"
!define MUI_ICON "..\assets\classwidget\classwidget.ico"
!define MUI_UNICON "..\assets\classwidget\classwidget.ico"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\LICENSE"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\ClassWidget.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Function .onInit
  StrCpy $AutoUpdate 0
  IfSilent 0 manual
  ${GetParameters} $0
  StrCmp $0 "/S /CWUPDATE" 0 manual
  ; Only update a registered per-user installation. Never force-stop another
  ; process or use a user-provided destination for the automatic workflow.
  ReadRegStr $INSTDIR HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "InstallLocation"
  StrCmp $INSTDIR "" invalid
  IfFileExists "$INSTDIR\ClassWidget.exe" 0 invalid
  IfFileExists "$INSTDIR\Uninstall.exe" 0 invalid
  StrCpy $AutoUpdate 1
  StrCpy $2 300
  waiting:
    FindWindow $0 "ClassWidgetDesktopHost"
    StrCmp $0 0 0 retry
    ; The host window can disappear before a separate management window exits.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\ClassWidget.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r1'
    StrCmp $1 -1 retry
    System::Call 'kernel32::CloseHandle(p r1)'
    Goto done
  retry:
    Sleep 100
    IntOp $2 $2 - 1
    IntCmp $2 0 invalid invalid waiting
  invalid:
    MessageBox MB_OK|MB_ICONEXCLAMATION "更新未完成，请确认原安装位置，退出 ClassWidget 后重新运行安装包。"
    SetErrorLevel 2
    Abort
  manual:
  FindWindow $0 "ClassWidgetDesktopHost"
  StrCmp $0 0 done
  MessageBox MB_OK "请先管理员解锁并正常退出 ClassWidget，再安装或更新。"
  Abort
  done:
FunctionEnd
Function .onInstSuccess
  StrCmp $AutoUpdate 1 0 done
  ClearErrors
  Exec '"$INSTDIR\ClassWidget.exe" --background'
  IfErrors 0 done
  MessageBox MB_OK|MB_ICONEXCLAMATION "更新已完成，请从开始菜单打开 ClassWidget。"
  done:
FunctionEnd
Function .onInstFailed
  StrCmp $StagedExe "" +2
  Delete "$StagedExe"
  StrCmp $AutoUpdate 1 0 done
  MessageBox MB_OK|MB_ICONEXCLAMATION "更新失败，请检查磁盘空间和安装目录权限后重新运行安装包。"
  done:
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  ; Extract first, then replace on the same volume. Leave the previous
  ; executable usable if extraction or replacement fails.
  ClearErrors
  GetTempFileName $StagedExe "$INSTDIR"
  IfErrors failed
  File "/oname=$StagedExe" "${SOURCE_DIR}\ClassWidget.exe"
  IfErrors failed
  System::Call 'kernel32::MoveFileExW(w "$StagedExe", w "$INSTDIR\ClassWidget.exe", i 9) i.r1'
  StrCmp $1 1 staged
  failed:
    Abort "无法替换 ClassWidget.exe"
  staged:
  StrCpy $StagedExe ""
!ifndef OLD_FIXTURE
  File "${SOURCE_DIR}\vcruntime140.dll"
  SetOutPath "$INSTDIR\heif"
  File "${SOURCE_DIR}\heif\heif-convert.exe"
  File "${SOURCE_DIR}\heif\heif.dll"
  File "${SOURCE_DIR}\heif\libde265.dll"
  File "${SOURCE_DIR}\heif\NOTICE.txt"
  SetOutPath "$INSTDIR\heif\licenses"
  File "${SOURCE_DIR}\heif\licenses\getopt.c.txt"
  File "${SOURCE_DIR}\heif\licenses\getopt.h.txt"
  File "${SOURCE_DIR}\heif\licenses\getopt_long.c.txt"
  File "${SOURCE_DIR}\heif\licenses\heif-dec.txt"
  File "${SOURCE_DIR}\heif\licenses\libde265.txt"
  File "${SOURCE_DIR}\heif\licenses\libheif.txt"
  File "${SOURCE_DIR}\heif\licenses\LICENSE.md"
  File "${SOURCE_DIR}\heif\licenses\README.ijg"
  SetOutPath "$INSTDIR\heif\source"
  File "${SOURCE_DIR}\heif\source\build-heic-codec.cmd"
  File "${SOURCE_DIR}\heif\source\libde265.tar.gz"
  File "${SOURCE_DIR}\heif\source\libheif.tar.gz"
  File "${SOURCE_DIR}\heif\source\libjpeg-turbo.tar.gz"
  SetOutPath "$INSTDIR"
!endif
  File "${SOURCE_DIR}\LICENSE-Vitrine.txt"
  File "${SOURCE_DIR}\LICENSE-ClassWidget.txt"
  File "${SOURCE_DIR}\README-使用说明.txt"
  File "${SOURCE_DIR}\start-classwidget.ps1"
  File "${SOURCE_DIR}\恢复管理员密码.ps1"
  Delete "$INSTDIR\speech\cw-zipvoice.exe"
  Delete "$INSTDIR\speech\sherpa-onnx-c-api.dll"
  Delete "$INSTDIR\speech\onnxruntime.dll"
  Delete "$INSTDIR\speech\onnxruntime_providers_shared.dll"
  Delete "$INSTDIR\speech\SHERPA-LICENSE.txt"
  Delete "$INSTDIR\speech\ZIPVOICE-NOTICE.txt"
  Delete "$INSTDIR\speech\ORT-LICENSE.txt"
  Delete "$INSTDIR\speech\ORT-THIRD-PARTY.txt"
  RMDir "$INSTDIR\speech"
  SetOutPath "$INSTDIR\packs"
  Delete "$INSTDIR\packs\school-calendar-0.2.2.vitrine"
  Delete "$INSTDIR\packs\countdown-0.2.2.vitrine"
  Delete "$INSTDIR\packs\schedule-0.2.4.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.1.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.2.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.3.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.4.vitrine"
  Delete "$INSTDIR\packs\teaching-0.5.5.vitrine"
  Delete "$INSTDIR\packs\teaching-0.6.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.6.1.vitrine"
  Delete "$INSTDIR\packs\teaching-0.7.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.7.1.vitrine"
  Delete "$INSTDIR\packs\teaching-0.8.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.9.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.9.1.vitrine"
  Delete "$INSTDIR\packs\teaching-0.10.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.10.2.vitrine"
  Delete "$INSTDIR\packs\teaching-0.11.0.vitrine"
  Delete "$INSTDIR\packs\teaching-0.11.1.vitrine"
  File "${SOURCE_DIR}\packs\teaching-0.11.2.vitrine"
  SetOutPath "$INSTDIR"
  CreateDirectory "$SMPROGRAMS\ClassWidget"
  CreateShortcut "$SMPROGRAMS\ClassWidget\ClassWidget.lnk" "$INSTDIR\ClassWidget.exe"
  CreateShortcut "$SMPROGRAMS\ClassWidget\卸载 ClassWidget.lnk" "$INSTDIR\Uninstall.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "DisplayName" "ClassWidget"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "DisplayVersion" "0.11.2"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "Publisher" "ClassWidget"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "DisplayIcon" "$INSTDIR\ClassWidget.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget" "NoRepair" 1
  ; Preserve the user's current autostart choice and update only our own value.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClassWidgetDesktop"
  StrCmp $0 "" no_autostart
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClassWidgetDesktop" '"$INSTDIR\ClassWidget.exe" --background'
  no_autostart:
SectionEnd
Function un.onInit
  FindWindow $0 "ClassWidgetDesktopHost"
  StrCmp $0 0 done
  MessageBox MB_OK "请先管理员解锁并正常退出 ClassWidget，再卸载。课表和密码将保留。"
  Abort
  done:
FunctionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\ClassWidget\ClassWidget.lnk"
  Delete "$SMPROGRAMS\ClassWidget\卸载 ClassWidget.lnk"
  RMDir "$SMPROGRAMS\ClassWidget"
  Delete "$INSTDIR\ClassWidget.exe"
  Delete "$INSTDIR\vcruntime140.dll"
  Delete "$INSTDIR\heif\heif-convert.exe"
  Delete "$INSTDIR\heif\heif.dll"
  Delete "$INSTDIR\heif\libde265.dll"
  Delete "$INSTDIR\heif\NOTICE.txt"
  Delete "$INSTDIR\heif\licenses\getopt.c.txt"
  Delete "$INSTDIR\heif\licenses\getopt.h.txt"
  Delete "$INSTDIR\heif\licenses\getopt_long.c.txt"
  Delete "$INSTDIR\heif\licenses\heif-dec.txt"
  Delete "$INSTDIR\heif\licenses\libde265.txt"
  Delete "$INSTDIR\heif\licenses\libheif.txt"
  Delete "$INSTDIR\heif\licenses\LICENSE.md"
  Delete "$INSTDIR\heif\licenses\README.ijg"
  Delete "$INSTDIR\heif\source\build-heic-codec.cmd"
  Delete "$INSTDIR\heif\source\libde265.tar.gz"
  Delete "$INSTDIR\heif\source\libheif.tar.gz"
  Delete "$INSTDIR\heif\source\libjpeg-turbo.tar.gz"
  RMDir "$INSTDIR\heif\source"
  RMDir "$INSTDIR\heif\licenses"
  RMDir "$INSTDIR\heif"
  Delete "$INSTDIR\LICENSE-Vitrine.txt"
  Delete "$INSTDIR\LICENSE-ClassWidget.txt"
  Delete "$INSTDIR\README-使用说明.txt"
  Delete "$INSTDIR\start-classwidget.ps1"
  Delete "$INSTDIR\恢复管理员密码.ps1"
  Delete "$INSTDIR\packs\*.vitrine"
  RMDir "$INSTDIR\packs"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClassWidgetDesktop"
  StrCmp $0 '"$INSTDIR\ClassWidget.exe"' remove_autostart
  StrCmp $0 '"$INSTDIR\ClassWidget.exe" --background' 0 keep_autostart
  remove_autostart:
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClassWidgetDesktop"
  keep_autostart:
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget"
  ; Never delete any user profile, original Vitrine or Phase 05 installation.
SectionEnd
