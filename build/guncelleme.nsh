; Uygulamanın başlattığı güncelleme soru sormaz: menü yerine küçük bir bilgi yazısı görünür, bitince uygulama yeniden açılır.
; Kural yeni kurulum dosyasında durduğu için eski sürümlerden geçerken de geçerlidir.
!macro medKart
  InitPluginsDir
  File "/oname=$PLUGINSDIR\guncelleniyor.bmp" "${BUILD_RESOURCES_DIR}\guncelleniyor.bmp"
  Banner::show " "
  Banner::getWindow
  Pop $R1
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\guncelleniyor.bmp", i 0, i 0, i 0, i 0x10) p .R2'
  ${if} $R1 P<> 0
  ${andIf} $R2 P<> 0
    ; Yazının yerini kart alır: 440x120, ekranın ortasında, çerçevesiz. Hep üstte durmaz; hata çıkarsa iletisini örtmesin.
    GetDlgItem $R3 $R1 1030
    System::Call 'user32::SetWindowLong(p R1, i -16, i 0x90000000)'
    System::Call 'user32::SetWindowLong(p R1, i -20, i 0x00000080)'
    System::Call 'user32::SetWindowLong(p R3, i -16, i 0x5000000E)'
    SendMessage $R3 0x0172 0 $R2
    System::Call 'user32::GetSystemMetrics(i 0) i .R4'
    System::Call 'user32::GetSystemMetrics(i 1) i .R5'
    IntOp $R4 $R4 - 440
    IntOp $R4 $R4 / 2
    IntOp $R5 $R5 - 120
    IntOp $R5 $R5 / 2
    System::Call 'user32::MoveWindow(p R3, i 0, i 0, i 440, i 120, i 1)'
    System::Call 'user32::SetWindowPos(p R1, p 0, i R4, i R5, i 440, i 120, i 0x0060)'
  ${endif}
!macroend
; Uygulamanın klasöründen çalışan program var mı: $R8 = 10 var, 11 yok. Hazır denetim, tek süreç çalışırken onu göremiyor.
!macro medAcikMi
  System::Call 'kernel32::SetEnvironmentVariable(t "MEDPDF_YER", t "$INSTDIR\")'
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "$$y = $$env:MEDPDF_YER; if (@(Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$y, 'OrdinalIgnoreCase') }).Count) { exit 10 } else { exit 11 }"`
  Pop $R8
  ; PowerShell çalışmıyorsa programın adına bakılır.
  ${if} $R8 != 10
  ${andIf} $R8 != 11
    nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop $R8
    ${if} $R8 == 0
      StrCpy $R8 10
    ${else}
      StrCpy $R8 11
    ${endif}
  ${endif}
!macroend
!macro customCheckAppRunning
  !insertmacro medAcikMi
  ${if} $R8 == 10
    ${ifNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
    ${endif}
    ; Güncellemede uygulama kendisi kapanır; önce ona süre verilir.
    StrCpy $R7 0
    ${doWhile} $R7 < 12
      ${if} $R7 > 3
        nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "$$y = $$env:MEDPDF_YER; Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$y, 'OrdinalIgnoreCase') } | % { Stop-Process -Id $$_.ProcessId -Force }"`
        Pop $R9
        nsExec::Exec `"$CmdPath" /C taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"`
        Pop $R9
      ${endif}
      Sleep 700
      !insertmacro medAcikMi
      ${if} $R8 == 11
        ${exitDo}
      ${endif}
      IntOp $R7 $R7 + 1
      ${if} $R7 == 12
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
        Quit
        StrCpy $R7 4
      ${endif}
    ${loop}
  ${endif}
!macroend
; Yer yoksa eski sürüme dokunulmadan durulur; yarım kalan kurulum uygulamasız bırakırdı.
!macro medYerVarMi
  ${GetRoot} "$INSTDIR" $R0
  ClearErrors
  ${DriveSpace} "$R0\" "/D=F /S=M" $R1
  ${ifNot} ${Errors}
  ${andIf} $R1 != ""
  ${andIf} $R1 < 400
    ${ifNot} ${Silent}
      MessageBox MB_OK|MB_ICONEXCLAMATION "MED-PDF güncellenemedi: $R0 diskinde yer kalmamış.$\r$\n$\r$\nEn az 400 MB yer açıp yeniden dene. Kurulu sürüm olduğu gibi duruyor."
      ExecShell "open" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${endif}
    !insertmacro quitSuccess
  ${endif}
!macroend
!macro customInit
  ${if} ${isUpdated}
  ${andIfNot} ${UAC_IsInnerInstance}
    !insertmacro medYerVarMi
  ${endif}
  ${if} ${isUpdated}
  ${andIfNot} ${Silent}
    SetSilent silent
    ${ifNot} ${UAC_IsInnerInstance}
      !insertmacro medKart
      ; Bütün kullanıcılar için kurulmuşsa Windows izin sorar. İzin verilmezse eski sürüm yeniden açılır.
      ${if} $hasPerMachineInstallation == "1"
      ${andIfNot} ${UAC_IsAdmin}
        Sleep 2000
        !insertmacro UAC_RunElevated
        ${if} $0 <> 0
          ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
          ExecShell "open" "$R0\${APP_EXECUTABLE_FILENAME}"
        ${endif}
        Banner::destroy
        !insertmacro quitSuccess
      ${endif}
    ${endif}
  ${endif}
!macroend
