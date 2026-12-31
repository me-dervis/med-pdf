#!/bin/bash
# Güncellemede de çalışır; bağ yalnızca uygulama gerçekten kaldırıldıysa silinir.
[ -e '/opt/${sanitizedProductName}/${executable}' ] || rm -f '/usr/bin/${executable}'
