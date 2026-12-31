#!/bin/bash
# Uygulamayı açar. Sistemde gereken bir parça eksikse sessizce kapanmak yerine ne kurulacağını söyler.
yer=$(dirname "$(readlink -f "$0")") ad=$(basename "$(readlink -f "$0")")
eksik=$(ldd "$yer/$ad-asil" 2>&1 | grep 'not found')
if [ -n "$eksik" ]; then
  if grep -q webkit2gtk <<<"$eksik"; then
    ileti='MED-PDF için sistemin WebKitGTK 4.1 parçası gerekiyor. Uçbirimde şunu çalıştırıp MED-PDF’i yeniden aç:

Debian, Ubuntu, Pardus, Mint: sudo apt install libwebkit2gtk-4.1-0
Fedora: sudo dnf install webkit2gtk4.1
Arch: sudo pacman -S webkit2gtk-4.1'
  else
    ileti="Bu Linux sürümü MED-PDF’in gerektirdiği parçaları içermiyor. Ubuntu 22.04, Debian 12 ya da daha yeni bir sürüm gerekir.

$(head -4 <<<"$eksik")"
  fi
  printf '%s\n' "$ileti" >&2
  if command -v zenity >/dev/null; then zenity --error --no-markup --title=MED-PDF --width=460 --text="$ileti"
  elif command -v kdialog >/dev/null; then kdialog --title MED-PDF --error "$ileti"
  elif command -v xmessage >/dev/null; then xmessage -center "$ileti"
  elif command -v notify-send >/dev/null; then notify-send MED-PDF "$ileti"; fi
  exit 1
fi
exec -a "$ad" "$yer/$ad-asil" "$@"
