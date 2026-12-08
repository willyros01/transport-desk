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
