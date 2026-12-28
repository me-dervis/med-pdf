#!/bin/bash
# Paketi sanal ekranda açar, görüntüsünü ekran.png'ye alır; pencere boş kalırsa ortamı da yazar.
set -u; app=$1
bak() { # ad, ortam değişkenleri
  local ad=$1; shift
  env "$@" xvfb-run -a -s '-screen 0 1400x1000x24' dbus-run-session -- bash -c "openbox 2>/dev/null & sleep 1; '$app' & pid=\$!
    for i in \$(seq 1 20); do sleep 2; import -window root '$ad.png'; [ \$(identify -format %k '$ad.png') -gt 50 ] && break; done
    xwininfo -root -tree | grep -iE '[0-9]{3,}x[0-9]{3,}'; kill -0 \$pid && kill \$pid"
  local renk; renk=$(identify -format %k "$ad.png"); echo "$ad: $renk renk"; [ "$renk" -gt 50 ]
}
bak ekran A=1 && exit 0
dpkg -l | grep -E 'webkit2gtk|libgl1-mesa|libegl'
bak ekran-dmabuf WEBKIT_DISABLE_DMABUF_RENDERER=1
bak ekran-bilesim WEBKIT_DISABLE_COMPOSITING_MODE=1
bak ekran-yazilim LIBGL_ALWAYS_SOFTWARE=1
echo '::error::Pencere boş açıldı'; exit 1
