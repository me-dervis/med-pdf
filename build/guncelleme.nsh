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
    ; Yazının yerini kart alır: 440x120, ekranın ortasında, çerçevesiz.
    GetDlgItem $R3 $R1 1030
    System::Call 'user32::SetWindowLong(p R1, i -16, i 0x90000000)'
    System::Call 'user32::SetWindowLong(p R1, i -20, i 0x00000008)'
    System::Call 'user32::SetWindowLong(p R3, i -16, i 0x5000000E)'
    SendMessage $R3 0x0172 0 $R2
    System::Call 'user32::GetSystemMetrics(i 0) i .R4'
    System::Call 'user32::GetSystemMetrics(i 1) i .R5'
    IntOp $R4 $R4 - 440
    IntOp $R4 $R4 / 2
    IntOp $R5 $R5 - 120
    IntOp $R5 $R5 / 2
    System::Call 'user32::MoveWindow(p R3, i 0, i 0, i 440, i 120, i 1)'
    System::Call 'user32::SetWindowPos(p R1, p -1, i R4, i R5, i 440, i 120, i 0x0060)'
  ${endif}
!macroend
!macro customInit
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
