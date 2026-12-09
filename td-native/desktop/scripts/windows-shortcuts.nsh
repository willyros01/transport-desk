; Transport Desk desktop shortcut.
; Tauri's standard installer can write the desktop shortcut a second time from
; the Finish page ("Create desktop shortcut" tick box), after this hook has
; already made it. That second write (which also edits the shortcut's
; properties) left an empty shortcut on some PCs until a reinstall. Removing
; the tick box means the shortcut below is the only and final one.
!macro NSIS_HOOK_PREFINISHPAGE
  !undef MUI_FINISHPAGE_SHOWREADME
  !undef MUI_FINISHPAGE_SHOWREADME_TEXT
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" td_target_ok
  Abort "Transport Desk executable is missing."
  td_target_ok:
  SetOutPath "$INSTDIR"
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
  ClearErrors
  CreateShortCut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
  IfErrors 0 td_shortcut_ok
  Abort "Transport Desk desktop shortcut creation failed."
  td_shortcut_ok:
!macroend
