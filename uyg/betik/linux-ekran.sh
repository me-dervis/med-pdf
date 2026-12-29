#!/bin/bash
# Paketi sanal ekranda gerçek bir belgeyle açar, sayfa çizilene kadar ekran.png'ye görüntü alır; çizilmezse ortamı da yazar.
set -u; app=$1 ad=${2:-ekran}
node uyg/betik/kirmizi.mjs yaz kirmizi.pdf
bak() { # ad, ortam değişkenleri
  local ad=$1; shift
  env "$@" xvfb-run -a -s '-screen 0 1400x1000x24' dbus-run-session -- bash -c "openbox 2>/dev/null & sleep 1; '$app' '$PWD/kirmizi.pdf' & pid=\$!
    for i in \$(seq 1 20); do sleep 2; import -window root -depth 8 'PNG24:$ad.png'; node uyg/betik/kirmizi.mjs bak '$ad.png' >/dev/null && break; done
    xwininfo -root -tree | grep -iE '[0-9]{3,}x[0-9]{3,}'; pgrep -af medpdf-motor; kill \$pid"
  node uyg/betik/kirmizi.mjs bak "$ad.png"
}
bak "$ad" A=1 && exit 0
dpkg -l | grep -E 'webkit2gtk|libgl1-mesa|libegl'
bak $ad-dmabuf WEBKIT_DISABLE_DMABUF_RENDERER=1
bak $ad-bilesim WEBKIT_DISABLE_COMPOSITING_MODE=1
bak $ad-yazilim LIBGL_ALWAYS_SOFTWARE=1
echo '::error::Belge çizilmedi'; exit 1
