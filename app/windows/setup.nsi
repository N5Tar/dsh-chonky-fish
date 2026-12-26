Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!include "nsDialogs.nsh"
Var Owners
Var LockLabel
Var LastBlocked
Var RefreshCount
Var Portable
Var PreviousDir
!define PRODUCT "大肥鱼"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChonkyFish"
!define WEBVIEW "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "${PRODUCT}"
OutFile "${SETUP_OUT}"
InstallDir "$LOCALAPPDATA\Programs\ChonkyFish"
InstallDirRegKey HKCU "${UNKEY}" "InstallLocation"
!define MUI_ICON ".build\pet.ico"
!define MUI_UNICON ".build\pet.ico"
SetCompressor zlib
!define MUI_DIRECTORYPAGE_TEXT_TOP "原目录可直接升级。换盘请选择新的专用空文件夹，例如 E:\Apps\ChonkyFish。请先从托盘退出大肥鱼。用户资料保留在原位置。"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckInstallDirectory
!insertmacro MUI_PAGE_DIRECTORY
Page custom WaitForUpdate
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=2052 "FileDescription" "大肥鱼 ChonkyFish 安装与卸载程序"
VIAddVersionKey /LANG=2052 "CompanyName" "N5Tar"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Copyright (c) 2026 N5Tar"
VIAddVersionKey /LANG=2052 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}.0"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "请使用 Windows x64。"
    Abort
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/PORTABLE" $1
  ${IfNot} ${Errors}
    StrCpy $Portable "yes"
  ${EndIf}
FunctionEnd

Function CheckInstallDirectory
  ${GetRoot} "$INSTDIR" $0
  ${If} $0 == ""
  ${OrIf} $INSTDIR == "$0"
  ${OrIf} $INSTDIR == "$0\"
    MessageBox MB_ICONSTOP "请选择磁盘下的专用文件夹。" /SD IDOK
    Abort
  ${EndIf}
  ReadRegStr $PreviousDir HKCU "${UNKEY}" "InstallLocation"
  retryDirectory:
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors createFailed
  ${If} $PreviousDir != $INSTDIR
    ClearErrors
    FindFirst $2 $3 "$INSTDIR\*"
    IfErrors listFailed
    ${While} $3 != ""
      ${If} $3 != "."
      ${AndIf} $3 != ".."
        FindClose $2
        MessageBox MB_ICONSTOP "所选目录已有文件。请新建专用空文件夹，例如 E:\Apps\ChonkyFish，避免覆盖其他文件。" /SD IDOK
        Abort
      ${EndIf}
      FindNext $2 $3
    ${EndWhile}
    FindClose $2
  ${EndIf}
  ; Preserve the actual Windows error instead of a generic NSIS error flag.
  System::Call 'kernel32::GetTempFileNameW(w "$INSTDIR", w "nsf", i 0, w .r4) i.r6 ?e'
  Pop $7
  StrCmp $6 0 writeFailed
  retryDelete:
  ClearErrors
  Delete "$4"
  IfErrors deleteFailed
  ${If} $PreviousDir != ""
  ${AndIf} $PreviousDir != $INSTDIR
  ${AndIf} ${FileExists} "$PreviousDir\ChonkyFish.exe"
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "安装到 $INSTDIR 后，开始菜单和卸载入口将指向新目录。$\r$\n旧目录 $PreviousDir 将保留。请先退出旧版，确认新版可用后再手动清理旧文件，请勿运行旧卸载器。" /SD IDCANCEL IDOK accepted
    Abort
  ${EndIf}
  accepted:
  Return
  createFailed:
    MessageBox MB_RETRYCANCEL|MB_ICONSTOP "无法创建目录 $INSTDIR。请检查上级目录的写入权限或换个位置。" /SD IDCANCEL IDRETRY retryDirectory
    Abort
  listFailed:
    MessageBox MB_RETRYCANCEL|MB_ICONSTOP "无法读取 $INSTDIR 的目录内容。请检查读取权限。" /SD IDCANCEL IDRETRY retryDirectory
    Abort
  writeFailed:
    ${If} $7 == 5
      MessageBox MB_RETRYCANCEL|MB_ICONSTOP "Windows 拒绝安装程序写入 $INSTDIR（错误 5）。请检查目录权限。若从低完整性目录启动，请关闭后使用构建命令输出的用户目录安装包。" /SD IDCANCEL IDRETRY retryDirectory
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONSTOP "无法在 $INSTDIR 创建临时文件（Windows 错误 $7）。请检查空间和路径长度。" /SD IDCANCEL IDRETRY retryDirectory
    ${EndIf}
    Abort
  deleteFailed:
    MessageBox MB_RETRYCANCEL|MB_ICONSTOP "无法删除测试文件 $4。请检查文件占用和删除权限。" /SD IDCANCEL IDRETRY retryDelete
    Abort
FunctionEnd

!include "wait-files.nsh"

Section "大肥鱼"
  ; An extracted copy never installs prerequisites or changes the user's shortcuts or registry.
  ${If} $Portable == "yes"
    Goto extract
  ${EndIf}
  ${If} ${Silent}
    Call CheckInstallDirectory
  ${EndIf}
  Call CheckUpdateFiles
  ${If} $3 != 0
    MessageBox MB_ICONSTOP "文件仍无法更新：$5（Windows 错误 $3）。请关闭占用程序后重试。" /SD IDOK
    Abort
  ${EndIf}
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    File /oname=$PLUGINSDIR\WebView2Setup.exe "${BOOTSTRAP}"
    ExecWait '"$PLUGINSDIR\WebView2Setup.exe" /silent /install' $1
    ${If} $1 != 0
      MessageBox MB_ICONSTOP "WebView2 安装失败。请检查网络或先安装 Microsoft Edge WebView2 Runtime。"
      Abort
    ${EndIf}
  ${EndIf}
  extract:
  SetOutPath "$INSTDIR"
  File /r ".build\win-x64\*"
  ${If} $Portable == "yes"
    Return
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\大肥鱼.lnk" "$INSTDIR\ChonkyFish.exe" "" "$INSTDIR\ChonkyFish.ico"
  ReadRegStr $0 HKCU "${UNKEY}" "DesktopShortcut"
  ${If} $0 == "$DESKTOP\${PRODUCT}.lnk"
  ${OrIfNot} ${FileExists} "$DESKTOP\${PRODUCT}.lnk"
    ClearErrors
    CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\ChonkyFish.exe" "" "$INSTDIR\ChonkyFish.ico"
    ${IfNot} ${Errors}
      WriteRegStr HKCU "${UNKEY}" "DesktopShortcut" "$DESKTOP\${PRODUCT}.lnk"
    ${EndIf}
  ${EndIf}
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ChonkyFish.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  !include ".build\remove-files.nsh"
  ReadRegStr $1 HKCU "${UNKEY}" "InstallLocation"
  ${If} $1 == $INSTDIR
    Delete "$SMPROGRAMS\大肥鱼.lnk"
    ReadRegStr $0 HKCU "${UNKEY}" "DesktopShortcut"
    ${If} $0 == "$DESKTOP\${PRODUCT}.lnk"
      Delete "$DESKTOP\${PRODUCT}.lnk"
    ${EndIf}
    DeleteRegKey HKCU "${UNKEY}"
  ${EndIf}
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
