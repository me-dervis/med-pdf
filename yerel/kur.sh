#!/bin/bash
# Bir platformun yerel parçalarını hazırlar: PDFium (hazır yayın), Leptonica ve Tesseract (kaynaktan), hattın C++ parçaları.
# yerel/kur.sh <win32-x64|linux-x64|linux-arm64|darwin-x64|darwin-arm64>
# Sonuç: yerel/<platform>/ (dağıtılan kitaplık ve lisanslar) ve ara-<platform>/ (motora bağlanan nesneler).
# macOS'ta sistemin derleyicisi, diğerlerinde zig kullanılır (ZIG değişkeni ya da `python -m ziglang`); böylece eski dağıtımlarda da çalışan dosya çıkar.
set -euo pipefail
P=$1; KOK=$(cd "$(dirname "$0")/.." && pwd); INDIR=${MEDPDF_INDIR:-$KOK/ara-indir}; ARA=$KOK/ara-$P; OUT=$KOK/yerel/$P
command -v cygpath >/dev/null && { KOK=$(cygpath -m "$KOK"); INDIR=$(cygpath -m "$INDIR"); ARA=$(cygpath -m "$ARA"); OUT=$(cygpath -m "$OUT"); }
mkdir -p "$INDIR" "$ARA" "$OUT"
get() { # adres sha256 dosya
  [ -f "$INDIR/$3" ] || curl -fsSL --retry 3 -o "$INDIR/$3" "$1"
  echo "$2 *$INDIR/$3" | if command -v sha256sum >/dev/null; then sha256sum -c --quiet -; else shasum -a 256 -c --quiet -; fi
}
V=42388d3b4c9895d6672f5da357b1429678a0994c
case $P in
  win32-x64) H=066af331f2fd985590b64c472c41606a588ca94d691de1c7edf4c08a5d130b84 L=embedpdf.dll T=x86_64-windows-gnu;;
  linux-x64) H=4a21857848e848df2c1e05206cceab478f78c66608700c74cf5ebf2334f89859 L=libembedpdf.so T=x86_64-linux-gnu.2.31;;
  linux-arm64) H=3d04bc18730ba705e09190c82ae50b9d2cad1aa0ce960986159b028df44a6c3f L=libembedpdf.so T=aarch64-linux-gnu.2.31;;
  darwin-x64) H=032cd3067599a6661f9549b35e1fc83bab851c51a72ad57e88d88e46eb8877e9 L=libembedpdf.dylib T=x86_64-apple-macos11;;
  darwin-arm64) H=23505c2bd6cc2ba22d68550568bf5be216c7b0e98fb375bd5efc8bd8bdfdff7f L=libembedpdf.dylib T=arm64-apple-macos11;;
  *) echo "Bilinmeyen platform: $P"; exit 1;;
esac
get "https://github.com/embedpdf/runtime/releases/download/runtime-$V/libembedpdf-runtime-$P-42388d3b4.tar.gz" $H pdfium-$P.tar.gz
rm -rf "$ARA/pdfium"; mkdir -p "$ARA/pdfium"; tar xz -C "$ARA/pdfium" < "$INDIR/pdfium-$P.tar.gz"
cp "$(find "$ARA/pdfium" -name "$L" | head -1)" "$OUT/$L"
get https://codeload.github.com/DanBloomberg/leptonica/tar.gz/4af068b56a9674da915debea4ed7e1b9885b17e8 d1ac8d3c3a54bc3e9c41f734ad84122ac2de0a2d9254fddbd2b9a9da7428b7c4 leptonica.tar.gz
get https://codeload.github.com/Balearica/tesseract/tar.gz/2a9c1c49c360462733c386d2a44fcd22c4e21411 67e83745bd7fc6940c17e2c5142985f709e448e26b452231a362f5dd0f5e071f tesseract.tar.gz
for n in leptonica tesseract; do [ -d "$ARA/$n" ] || { mkdir "$ARA/$n"; tar xz -C "$ARA/$n" --strip-components 1 < "$INDIR/$n.tar.gz"; [ $n = leptonica ] || (cd "$ARA/$n" && tr -d '\r' < "$KOK/yerel/yama/tesseract.patch" | patch -p1 --binary -s); }; done

if [ "${P%-*}" = darwin ]; then
  A=${P#*-}; [ $A = x64 ] && A=x86_64
  CC="clang -target $T"; CXX="clang++ -target $T -stdlib=libc++"; CM=(-DCMAKE_OSX_ARCHITECTURES=$A -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0)
  [ "$(uname -m)" = "$A" ] || CM+=(-DCMAKE_SYSTEM_NAME=Darwin -DCMAKE_SYSTEM_PROCESSOR=$A)
else
  Z=${ZIG:-$(python3 -c "import ziglang,os;print(os.path.join(os.path.dirname(ziglang.__file__),'zig'))")}
  [ "${OS:-}" != Windows_NT ] || Z=$(cygpath -m "$Z")
  CC="$Z cc -target $T"; CXX="$Z c++ -target $T"
  case $P in win32*) S=Windows;; *) S=Linux;; esac
  X=sh; E=; [ "${OS:-}" = Windows_NT ] && { X=bat; E='%*'; } || E='"$@"'
  for k in ar ranlib; do if [ $X = bat ]; then printf '@"%s" %s %s\r\n' "$Z" $k "$E" > "$ARA/$k.bat"; else printf '#!/bin/sh\nexec "%s" %s %s\n' "$Z" $k "$E" > "$ARA/$k.sh"; chmod +x "$ARA/$k.sh"; fi; done
  cat > "$ARA/zig.cmake" <<C
set(CMAKE_SYSTEM_NAME $S)
set(CMAKE_SYSTEM_PROCESSOR ${T%%-*})
set(CMAKE_C_COMPILER "$Z" cc)
set(CMAKE_CXX_COMPILER "$Z" c++)
set(CMAKE_AR "$ARA/ar.$X")
set(CMAKE_RANLIB "$ARA/ranlib.$X")
set(CMAKE_C_COMPILER_TARGET $T)
set(CMAKE_CXX_COMPILER_TARGET $T)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
C
  CM=(-DCMAKE_TOOLCHAIN_FILE="$ARA/zig.cmake")
fi
[ -n "${NINJA:-}" ] || command -v ninja >/dev/null || { NINJA=$(python3 -c "import ninja,os;print(os.path.join(ninja.BIN_DIR,'ninja'+('.exe' if os.name=='nt' else '')))"); [ "${OS:-}" != Windows_NT ] || NINJA=$(cygpath -m "$NINJA"); }
G=(-G Ninja -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF); [ -n "${NINJA:-}" ] && G+=(-DCMAKE_MAKE_PROGRAM="$NINJA")
OFF=(); for k in ZLIB PNG GIF JPEG TIFF PkgConfig; do OFF+=(-DCMAKE_DISABLE_FIND_PACKAGE_$k=ON); done; OFF+=(-DOPENJPEG_SUPPORT=OFF)
cmake -S "$ARA/leptonica" -B "$ARA/lept-b" "${G[@]}" "${CM[@]}" "${OFF[@]}" -DSW_BUILD=OFF -DBUILD_PROG=OFF -DHAVE_FMEMOPEN=0 -DHAVE_FSTATAT=0 -DCMAKE_INSTALL_PREFIX="$ARA/kur" >"$ARA/lept.log"
cmake --build "$ARA/lept-b" --target install >>"$ARA/lept.log"
cmake -S "$ARA/tesseract" -B "$ARA/tess-b" "${G[@]}" "${CM[@]}" -DLeptonica_DIR="$ARA/kur/lib/cmake/leptonica" -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH -DSW_BUILD=OFF -DBUILD_TRAINING_TOOLS=OFF -DBUILD_TESTS=OFF -DDISABLED_LEGACY_ENGINE=ON -DDISABLE_ARCHIVE=ON -DDISABLE_CURL=ON -DDISABLE_TIFF=ON -DGRAPHICS_DISABLED=ON -DOPENMP_BUILD=OFF -DFAST_FLOAT=ON -DENABLE_NATIVE=OFF -DENABLE_LTO=OFF >"$ARA/tess.log"
cmake --build "$ARA/tess-b" --target libtesseract >>"$ARA/tess.log"
mkdir -p "$ARA/kitaplik"; cp "$(find "$ARA/kur" -name 'libleptonica*.a' | head -1)" "$ARA/kitaplik/libleptonica.a"; cp "$(find "$ARA/tess-b" -name 'libtesseract*.a' | head -1)" "$ARA/kitaplik/libtesseract.a"
I="-I$ARA/tesseract/include -I$ARA/tess-b/include -I$ARA/tess-b -I$ARA/kur/include/leptonica"
for d in api arch ccmain ccstruct ccutil classify cutil dict lstm textord viewer wordrec; do I="$I -I$ARA/tesseract/src/$d"; done
B="$CXX -std=c++17 -O2 -DNDEBUG -fPIC -w $I"
(cd "$KOK"; $B -c pas/tess.cc -o "$ARA/tess.o"; $B -DHAVE_CONFIG_H -fno-access-control -c pas/ag.cc -o "$ARA/ag.o"; $B -DHAVE_CONFIG_H -c pas/tess/lstmrecognizer.cpp -o "$ARA/lr.o")
cp "$ARA/tesseract/LICENSE" "$OUT/Tesseract-LICENSE.txt"; cp "$ARA/leptonica/leptonica-license.txt" "$OUT/Leptonica-LICENSE.txt"; cp "$KOK/yerel/PDFium-LICENSE.txt" "$OUT/PDFium-LICENSE.txt"
echo "$P hazır"
