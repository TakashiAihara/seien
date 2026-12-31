; A small installer that replaces only seien's own code (resources\app.asar) in an installed copy, for
; people who do not want to download Electron again for every change. scripts/build-patch.ts builds it.
Unicode true
Name "seien patch"
OutFile "${OUT}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AutoCloseWindow true
ShowInstDetails show
; Where electron-builder's one-click installer puts the app for the current user.
InstallDir "$LOCALAPPDATA\Programs\seien"

Page instfiles

!macro Fail text
  MessageBox MB_OK|MB_ICONSTOP "${text}" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

; Files that come with Electron and differ between its versions. Code built for one version may not run
; on another, so the patch goes only onto the version it was built with.
!macro RequireSize file size
  ClearErrors
  FileOpen $0 "$INSTDIR\${file}" r
  ${If} ${Errors}
    !insertmacro Fail "seien のインストール先に ${file} がありません。通常のインストーラを使ってください。"
  ${EndIf}
  FileSeek $0 0 END $1
  FileClose $0
  ${If} $1 != ${size}
    !insertmacro Fail "この patch は、いま入っている seien とは別の版の Electron 向けです。通常のインストーラを使ってください。何も変えていません。"
  ${EndIf}
!macroend

!include LogicLib.nsh

Function IsRunning
  nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq seien.exe" /NH | find /I "seien.exe"'
  Pop $0
FunctionEnd

Section
  ${IfNot} ${FileExists} "$INSTDIR\seien.exe"
    !insertmacro Fail "seien が見つかりません。先に通常のインストーラで入れてください。"
  ${EndIf}

  !insertmacro RequireSize "v8_context_snapshot.bin" ${SNAPSHOT_SIZE}
  !insertmacro RequireSize "icudtl.dat" ${ICU_SIZE}
  !insertmacro RequireSize "resources.pak" ${PAK_SIZE}

  DetailPrint "seien を終了しています"
  nsExec::Exec 'taskkill /IM seien.exe'
  Pop $0
  ${For} $2 1 10
    Call IsRunning
    ${If} $0 != 0
      ${ExitFor}
    ${EndIf}
    Sleep 500
  ${Next}
  Call IsRunning
  ${If} $0 == 0
    ; Without /T: seien itself may have started this patch, which must not end with it.
    nsExec::Exec 'taskkill /F /IM seien.exe'
    Pop $0
    Sleep 1000
  ${EndIf}

  DetailPrint "中身を差し替えています"
  SetOutPath "$INSTDIR\resources"
  ClearErrors
  File "/oname=app.asar.new" "${ASAR}"
  ${If} ${Errors}
    Delete "app.asar.new"
    !insertmacro Fail "新しいファイルを書けませんでした。何も変えていません。"
  ${EndIf}

  Delete "app.asar.old"
  ClearErrors
  Rename "app.asar" "app.asar.old"
  ${If} ${Errors}
    Delete "app.asar.new"
    !insertmacro Fail "いまの seien を置き換えられませんでした。seien を終了してから、もう一度試してください。"
  ${EndIf}

  Rename "app.asar.new" "app.asar"
  ${If} ${Errors}
    Rename "app.asar.old" "app.asar"
    !insertmacro Fail "置き換えに失敗したので、元に戻しました。"
  ${EndIf}

  SetOutPath "$INSTDIR"
  Exec '"$INSTDIR\seien.exe"'
SectionEnd
