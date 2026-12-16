; minigis Windows 安装程序（NSIS 3.13）
; 构建方式：在仓库根目录执行
;   E:\minigis-tools\rust\NSIS\makensis.exe packaging\installer.nsi
; 产物：release\minigis_1.0.0_x64-setup.exe
;
; 安装包携带 Tauri 外壳（minigis.exe）和冻结好的 Python/GDAL 后端（backend\），
; 目标机器无需安装 Python、conda 或 Rust；安装时允许用户自选目录。

Unicode true
SetCompressor /SOLID lzma

!include "MUI2.nsh"

!define APP_NAME "minigis"
!define APP_VERSION "1.0.0"

Name "${APP_NAME}"
OutFile "..\release\minigis_1.0.0_x64-setup.exe"
InstallDir "$PROGRAMFILES64\minigis"
InstallDirRegKey HKLM "Software\minigis" "InstallDir"
RequestExecutionLevel admin

!define MUI_ABORTWARNING
!define MUI_ICON "..\desktop\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\desktop\src-tauri\icons\icon.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\minigis.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 minigis"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "minigis" SecMain
  SectionIn RO
  SetShellVarContext all

  SetOutPath "$INSTDIR"
  File /oname=minigis.exe "..\desktop\src-tauri\target\release\minigis-desktop.exe"

  SetOutPath "$INSTDIR\backend"
  File /r "..\desktop\src-tauri\resources\backend\*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr HKLM "Software\minigis" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "Publisher" "${APP_NAME}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "DisplayIcon" "$INSTDIR\minigis.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis" "NoRepair" 1

  CreateDirectory "$SMPROGRAMS\minigis"
  CreateShortCut "$SMPROGRAMS\minigis\minigis.lnk" "$INSTDIR\minigis.exe"
  CreateShortCut "$SMPROGRAMS\minigis\卸载 minigis.lnk" "$INSTDIR\uninstall.exe"
  CreateShortCut "$DESKTOP\minigis.lnk" "$INSTDIR\minigis.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  Delete "$INSTDIR\minigis.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR\backend"
  RMDir "$INSTDIR"

  Delete "$SMPROGRAMS\minigis\minigis.lnk"
  Delete "$SMPROGRAMS\minigis\卸载 minigis.lnk"
  RMDir "$SMPROGRAMS\minigis"
  Delete "$DESKTOP\minigis.lnk"

  DeleteRegKey HKLM "Software\minigis"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\minigis"
SectionEnd