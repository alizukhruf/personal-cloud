; Personal Cloud NSIS customization.
; The uninstaller removes only per-user shortcuts; user storage, settings,
; logs, and backups are intentionally preserved.

!macro customInstall
  ; Nothing extra: electron-builder owns shortcuts and file placement.
!macroend

!macro customUnInstall
  ; An upgrade runs the previous uninstaller before installing the new build.
  ; Keep the Startup shortcut in that case so auto-start survives updates.
  ${ifNot} ${isUpdated}
    Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Personal Cloud.lnk"
  ${endIf}
!macroend
