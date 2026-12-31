# Yayındaki sürümü kurar, yeni kurulumu uygulamanın başlattığı gibi başlatır: menü çıkmamalı, yeni sürüm kendiliğinden açılmalı.
# Yalnızca boş bir makinede (GitHub Actions) çalışır; kurulu MED-PDF'i değiştirir.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'Bu deneme kurulu uygulamayı değiştirir; yalnızca GitHub Actions üzerinde çalışır.' }
$new = Get-Item dist/MED-PDF-Kurulum-*.exe | Select-Object -First 1
$version = (Get-Content uyg/pencere/tauri.conf.json -Raw | ConvertFrom-Json).version
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Pencereler {
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  // Kurulum menüsünün İleri düğmesi 1 numaradır; bilgi yazısında düğme yoktur.
  public static string Menu() { string r = ""; EnumWindows((h, p) => { var c = new StringBuilder(99); GetClassName(h, c, 99); if (IsWindowVisible(h) && c.ToString() == "#32770" && GetDlgItem(h, 1) != IntPtr.Zero) { var t = new StringBuilder(200); GetWindowText(h, t, 200); r += "[" + t + "]"; } return true; }, IntPtr.Zero); return r; }
}
'@
# Ekranın görüntüsünü alır; belge ekranda mı diye bakar.
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save((Join-Path (Get-Location) $name)); $g.Dispose(); $i.Dispose()
}
node uyg/betik/kirmizi.mjs yaz kirmizi.pdf
function Installed {
  foreach ($r in 'HKCU:\Software', 'HKLM:\Software') {
    $e = Get-ItemProperty "$r\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'MED-PDF*' }
    if ($e) { return $e }
  }
}
# 0.21.6 eski altyapıyla, 0.21.7 bugünkü altyapıyla yazılmıştır; ikisinden de geçiş denenir.
foreach ($from in '0.21.7', '0.21.6') {
$old = Join-Path $env:RUNNER_TEMP "eski-$from.exe"
Invoke-WebRequest "https://github.com/me-dervis/med-pdf/releases/download/v$from/MED-PDF-Kurulum-$from.exe" -OutFile $old -UseBasicParsing
foreach ($mode in '/currentuser', '/allusers') {
  Start-Process $old -ArgumentList '/S', $mode -Wait
  $was = Installed
  if ($was.DisplayVersion -ne $from) { throw "$from kurulamadı ($mode)" }
  $p = Start-Process $new.FullName -ArgumentList '--updated', '--force-run' -PassThru
  $menu = ''; $app = $null; $card = $false; $end = (Get-Date).AddSeconds(120)
  while ((Get-Date) -lt $end -and -not ($p.HasExited -and $app)) {
    $menu += [Pencereler]::Menu()
    if (-not $card -and -not $p.HasExited -and ((Get-Date) - $p.StartTime).TotalSeconds -gt 4) { $card = $true; Shot "ekran-kart$($mode.Replace('/', '-')).png" }
    $app = Get-Process MED-PDF -ErrorAction SilentlyContinue | Select-Object -First 1
    Start-Sleep -Milliseconds 200
  }
  $now = Installed
  "$mode : $($was.DisplayVersion) -> $($now.DisplayVersion), uygulama: $($app.Path), menü: '$menu'"
  if ($menu) { throw 'Kurulum menüsü göründü.' }
  if ($now.DisplayVersion -ne $version) { throw 'Yeni sürüm kurulmadı.' }
  if (-not $app) { throw 'Uygulama yeniden açılmadı.' }
  $folder = Split-Path $app.Path
  if (Test-Path (Join-Path $folder 'resources/app.asar')) { throw 'Eski sürümün dosyaları kaldı.' }
  Start-Sleep 5
  if ($app.HasExited) { throw 'Uygulama açılıp kapandı.' }
  # Belgesiz açık uygulama tek süreçtir; kurulum onu da görüp kapatmalı.
  Start-Process $new.FullName -ArgumentList '--updated', '/S' -Wait
  if (-not $app.HasExited) { throw 'Kurulum açık uygulamayı görmedi.' }
  if ((Installed).DisplayVersion -ne $version) { throw 'Açık uygulamanın üstüne kurulamadı.' }
  $app = Start-Process (Join-Path $folder 'MED-PDF.exe') -ArgumentList "`"$((Get-Item kirmizi.pdf).FullName)`"" -PassThru
  $end = (Get-Date).AddSeconds(40)
  do { Start-Sleep 2; Shot 'ekran-belge.png'; node uyg/betik/kirmizi.mjs bak ekran-belge.png } while ($LASTEXITCODE -and (Get-Date) -lt $end)
  if ($LASTEXITCODE) { throw 'Kurulan uygulama belgeyi çizmedi.' }
  Stop-Process -Id $app.Id -Force; Start-Sleep 3
  Start-Process (Join-Path $folder 'Uninstall MED-PDF.exe') -ArgumentList '/S', $mode -Wait; Start-Sleep 8
  if (Installed) { throw "Kaldırılamadı ($mode)" }
}
}
