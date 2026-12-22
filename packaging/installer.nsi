; recgis Windows 安装程序（NSIS 3.13）
; 构建方式：在仓库根目录执行
;   E:\minigis-tools\rust\NSIS\makensis.exe packaging\installer.nsi
; 产物：release\recgis_1.0.0_x64-setup.exe
;
; 安装包携带 Tauri 外壳（recgis.exe）和冻结好的 Python/GDAL 后端（backend\），
; 目标机器无需安装 Python、conda 或 Rust；安装时允许用户自选目录。

Unicode true
SetCompressor /SOLID lzma

!include "MUI2.nsh"

!define APP_NAME "recgis"
!define APP_VERSION "1.0.0"

Name "${APP_NAME}"
OutFile "..\release\recgis_1.0.0_x64-setup.exe"
InstallDir "$PROGRAMFILES64\recgis"
InstallDirRegKey HKLM "Software\recgis" "InstallDir"
RequestExecutionLevel admin

!define MUI_ABORTWARNING
!define MUI_ICON "..\desktop\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\desktop\src-tauri\icons\icon.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\recgis.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 recgis"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "recgis" SecMain
  SectionIn RO
  SetShellVarContext all

  SetOutPath "$INSTDIR"
  File /oname=recgis.exe "..\desktop\src-tauri\target\release\recgis-desktop.exe"

  SetOutPath "$INSTDIR\backend"
  File /r "..\desktop\src-tauri\resources\backend\*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr HKLM "Software\recgis" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "Publisher" "${APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "DisplayIcon" "$INSTDIR\recgis.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis" "NoRepair" 1

  CreateDirectory "$SMPROGRAMS\recgis"
  CreateShortCut "$SMPROGRAMS\recgis\recgis.lnk" "$INSTDIR\recgis.exe"
  CreateShortCut "$SMPROGRAMS\recgis\卸载 recgis.lnk" "$INSTDIR\uninstall.exe"
  CreateShortCut "$DESKTOP\recgis.lnk" "$INSTDIR\recgis.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  Delete "$INSTDIR\recgis.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR\backend"
  RMDir "$INSTDIR"

  Delete "$SMPROGRAMS\recgis\recgis.lnk"
  Delete "$SMPROGRAMS\recgis\卸载 recgis.lnk"
  RMDir "$SMPROGRAMS\recgis"
  Delete "$DESKTOP\recgis.lnk"

  DeleteRegKey HKLM "Software\recgis"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\recgis"
SectionEnd