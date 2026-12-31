; Kurulum sihirbazının açık teması
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "1D2523"
!define MUI_INSTFILESPAGE_COLORS "1F6B4F FFFFFF"
!define MUI_INSTFILESPAGE_PROGRESSBAR "colored"

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "MED-PDF-RUST kurulumu"
  !define MUI_WELCOMEPAGE_TEXT "Bu bir hız denemesidir; asıl MED-PDF'e ve PDF açma ayarlarına dokunmaz.$\r$\n$\r$\nPDF'lerini aç, ara, düzenle ve eklerine ulaş. Bir belge bozuk çıksa bile diğerleri açık kalır, kaydetmediğin değişiklikler kurtarılır.$\r$\n$\r$\nDevam etmek için İleri'ye bas."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!include "${BUILD_RESOURCES_DIR}\guncelleme.nsh"
