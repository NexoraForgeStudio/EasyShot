; EasyShot NSIS hooks, pulled in by electron-builder via build.nsis.include.
;
; Why this file exists
; --------------------
; EasyShot is a tray-resident app. Its main window 'close' handler calls
; window.hide() instead of quitting (see electron/main.ts), so the process keeps
; running. electron-builder's default CHECK_APP_RUNNING only posts WM_CLOSE to
; the window, the app swallows it and stays alive, and therefore:
;
;   1. EasyShot.exe / app.asar stay locked and the install cannot replace them,
;      so the upgrade stalls on "please close EasyShot" or lands half-applied;
;   2. the relaunch performed after install (runAfterFinish) hits the
;      single-instance lock in electron/main.ts and exits immediately, leaving
;      the OLD build on screen - the update looks like it silently failed.
;
; Killing the running instance before the install starts makes the in-place
; upgrade deterministic. The two helper processes the app spawns
; (easyshot-win.exe, easyshot-ocr.exe) are killed by name too, because they keep
; handles open inside resources/input.
;
; On a first-time install no process exists; taskkill fails with exit code 128
; and nsExec simply reports it, so the install continues as usual.

; Prefer electron-builder's own define so a product rename is picked up
; automatically, but fall back to the literal so this file also compiles
; stand-alone.
!ifdef APP_EXECUTABLE_FILENAME
  !define ES_KILL_TARGET "${APP_EXECUTABLE_FILENAME}"
!else
  !define ES_KILL_TARGET "EasyShot.exe"
!endif

!macro customInit
  DetailPrint "Closing any running ${ES_KILL_TARGET} instance..."
  ; No /T here on purpose. /T also kills child processes, and a future in-app
  ; updater (quitAndInstall) launches this installer FROM EasyShot - /T would
  ; then kill the installer itself mid-install. The helpers that actually hold
  ; locks on resources/input are killed by name below instead.
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${ES_KILL_TARGET}"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "easyshot-win.exe"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "easyshot-ocr.exe"'
  Pop $0
  ; Give Windows a moment to release file handles before files are replaced.
  Sleep 800
!macroend
