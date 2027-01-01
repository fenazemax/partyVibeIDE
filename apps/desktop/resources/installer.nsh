!macro customInstall
  CreateDirectory "$INSTDIR\bin"
  FileOpen $0 "$INSTDIR\bin\partyvibe.cmd" w
  FileWrite $0 '@echo off$\r$\nsetlocal$\r$\nstart "" "$INSTDIR\PartyVibeIDE.exe" %*$\r$\n'
  FileClose $0

  FileOpen $0 "$INSTDIR\bin\partyvibe" w
  FileWrite $0 '#!/bin/sh$\nexec "$INSTDIR\PartyVibeIDE.exe" "$$@" >/dev/null 2>&1 &$\n'
  FileClose $0

  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$target = ''$INSTDIR\bin''; $$cur = [Environment]::GetEnvironmentVariable(''Path'', ''User''); $$parts = @(); if ($$cur) { $$parts = $$cur -split '';'' | Where-Object { $$_ -and $$_.Trim() -ne '''' } }; if (-not ($$parts | Where-Object { $$_.Trim().TrimEnd(''\'',''/'') -ieq $$target.TrimEnd(''\'',''/'') })) { $$parts += $$target; [Environment]::SetEnvironmentVariable(''Path'', ($$parts -join '';''), ''User'') }"'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$target = ''$INSTDIR\bin''; $$cur = [Environment]::GetEnvironmentVariable(''Path'', ''User''); if ($$cur) { $$parts = $$cur -split '';'' | Where-Object { $$_ -and $$_.Trim() -ne '''' -and ($$_.Trim().TrimEnd(''\'',''/'') -ine $$target.TrimEnd(''\'',''/'') ) }; [Environment]::SetEnvironmentVariable(''Path'', ($$parts -join '';''), ''User'') }"'
  Delete "$INSTDIR\bin\partyvibe.cmd"
  Delete "$INSTDIR\bin\partyvibe"
  RMDir "$INSTDIR\bin"
!macroend
