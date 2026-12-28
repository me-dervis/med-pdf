; Kurulum sihirbazının açık teması
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "1D2523"
!define MUI_INSTFILESPAGE_COLORS "1F6B4F FFFFFF"
!define MUI_INSTFILESPAGE_PROGRESSBAR "colored"

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "MED-PDF kurulumu"
  !define MUI_WELCOMEPAGE_TEXT "PDF'lerini aç, ara, düzenle ve eklerine ulaş. Bir belge bozuk çıksa bile diğerleri açık kalır, kaydetmediğin değişiklikler kurtarılır.$\r$\n$\r$\nDevam etmek için İleri'ye bas."
  !insertmacro MUI_PAGE_WELCOME
!macroend

; PDF kaydı. Genel .pdf kaydı yalnızca boşsa yazılır; başka programın kaydına dokunulmaz.
; EditFlags 0x10000 (FTA_OpenIsSafe): Outlook gibi programlar her açılışta sormasın. Acrobat da aynısını yazar.
!macro medAssociate EXT CLASS EXE
  WriteRegStr SHELL_CONTEXT "Software\Classes\${CLASS}" "" "PDF belgesi"
  WriteRegDWORD SHELL_CONTEXT "Software\Classes\${CLASS}" "EditFlags" 0x00010000
  WriteRegStr SHELL_CONTEXT "Software\Classes\${CLASS}\DefaultIcon" "" "${EXE},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${CLASS}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${CLASS}\shell\open" "" "MED-PDF ile aç"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${CLASS}\shell\open\command" "" '"${EXE}" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}"
  ReadRegStr $R0 HKCR ".${EXT}" ""
  ${if} $R0 == ""
    WriteRegStr SHELL_CONTEXT "Software\Classes\.${EXT}" "" "${CLASS}"
  ${endif}
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)"
!macroend

!macro medUnassociate EXT CLASS
  ReadRegStr $R0 SHELL_CONTEXT "Software\Classes\.${EXT}" ""
  ${if} $R0 == "${CLASS}"
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}" ""
  ${endif}
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${CLASS}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${CLASS}"
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)"
!macroend

!macro customInstall
  !insertmacro medAssociate "pdf" "PDF belgesi" "$appExe"
!macroend

!macro customUnInstall
  !insertmacro medUnassociate "pdf" "PDF belgesi"
!macroend

!include "${BUILD_RESOURCES_DIR}\guncelleme.nsh"
