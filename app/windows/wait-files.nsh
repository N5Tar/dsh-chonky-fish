Function CheckUpdateFile
  System::Call 'kernel32::CreateFileW(w r5, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r2 ?e'
  Pop $3
  ${If} $2 != -1
    System::Call 'kernel32::CloseHandle(p r2)'
    StrCpy $3 0
  ${ElseIf} $3 == 2
    StrCpy $3 0
  ${EndIf}
FunctionEnd

Function CheckUpdateFiles
  StrCpy $3 0
  StrCmp $PreviousDir $INSTDIR 0 done
  StrCpy $5 "$INSTDIR\ChonkyFish.exe"
  Call CheckUpdateFile
  StrCmp $3 0 0 done
  StrCpy $5 "$INSTDIR\ChonkyFish.dll"
  Call CheckUpdateFile
  StrCmp $3 0 0 done
  StrCpy $5 "$INSTDIR\node.exe"
  Call CheckUpdateFile
  done:
FunctionEnd

Function IdentifyOwners
  StrCpy $Owners ""
  System::Call 'rstrtmgr::RmStartSession(*i .R0, i 0, w .R1) i.R2'
  StrCmp $R2 0 0 done
  System::Call 'rstrtmgr::RmRegisterResources(i R0, i 1, *w r5, i 0, p 0, i 0, p 0) i.R2'
  StrCmp $R2 0 0 cleanup
  ; RM_PROCESS_INFO is 668 bytes. Display up to four names from the snapshot.
  System::Alloc 21376
  Pop $R3
  StrCmp $R3 0 cleanup
  System::Call '*(i 32) p.R9'
  System::Call 'rstrtmgr::RmGetList(i R0, *i .R4, p R9, p R3, *i .R6) i.R2'
  System::Call '*$R9(i .R5)'
  System::Free $R9
  StrCmp $R2 0 0 release
  StrCpy $R4 $R3
  StrCpy $R6 0
  loop:
    IntCmp $R6 $R5 release
    IntCmp $R6 4 release
    System::Call '*$R4(i .R7, i, i, &w256 .R8)'
    StrCpy $Owners "$Owners$\r$\n$R8  (PID $R7)"
    IntOp $R4 $R4 + 668
    IntOp $R6 $R6 + 1
    Goto loop
  release:
  System::Free $R3
  cleanup:
  System::Call 'rstrtmgr::RmEndSession(i R0)'
  done:
FunctionEnd

Function RefreshLockStatus
  Call CheckUpdateFiles
  ${If} $3 == 0
    ${NSD_KillTimer} RefreshLockStatus
    GetDlgItem $0 $HWNDPARENT 1
    EnableWindow $0 1
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 1, p 0)'
    Return
  ${EndIf}
  IntOp $RefreshCount $RefreshCount - 1
  ${If} $RefreshCount <= 0
  ${OrIf} $LastBlocked != $5
    StrCpy $LastBlocked $5
    StrCpy $RefreshCount 5
    Call IdentifyOwners
    ${If} $Owners != ""
      StrCpy $0 "占用进程：$Owners"
    ${ElseIf} $3 == 5
      StrCpy $0 "Windows 拒绝写入。请检查只读属性和修改权限。"
    ${Else}
      StrCpy $0 "暂未查到占用进程（Windows 错误 $3）。请稍候或取消。"
    ${EndIf}
    ${NSD_SetText} $LockLabel "等待文件可写：$5$\r$\n$\r$\n$0"
  ${EndIf}
FunctionEnd

Function WaitForUpdate
  Call CheckUpdateFiles
  StrCmp $3 0 0 +2
  Abort
  !insertmacro MUI_HEADER_TEXT "等待文件可用" "文件释放后会自动继续，可随时取消。"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Quit
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 30u "请保存工作，从系统托盘选择「退出大肥鱼」。如果已经退出，请稍候，后台进程可能还在关闭。"
  Pop $0
  ${NSD_CreateLabel} 0 33u 100% 100u ""
  Pop $LockLabel
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 0
  StrCpy $RefreshCount 0
  ${NSD_CreateTimer} RefreshLockStatus 700
  Call RefreshLockStatus
  nsDialogs::Show
  ${NSD_KillTimer} RefreshLockStatus
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
FunctionEnd
