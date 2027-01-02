#!/usr/bin/env bash
# Install the MinGW-w64 + WABT toolchain used by build_windows_exe.py, without root.
# Downloads .deb packages and extracts them under $PREFIX (default ~/.local).
set -euo pipefail

PREFIX="${PREFIX:-$HOME/.local}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cd "$TMP"
echo "Downloading packages (about 95 MB)..."
apt-get download \
  wabt \
  binutils-mingw-w64-x86-64 \
  gcc-mingw-w64-x86-64-posix \
  gcc-mingw-w64-x86-64-win32 \
  gcc-mingw-w64-x86-64-posix-runtime \
  mingw-w64-x86-64-dev \
  mingw-w64-common \
  libisl23 \
  libmpc3

mkdir -p "$PREFIX/mingw" "$PREFIX/wabt" "$PREFIX/libs"

for deb in *.deb; do
  case "$deb" in
    *wabt*) dpkg-deb -x "$deb" "$PREFIX/wabt" ;;
    libisl*.deb|libmpc*.deb) dpkg-deb -x "$deb" "$PREFIX/libs" ;;
    *) dpkg-deb -x "$deb" "$PREFIX/mingw" ;;
  esac
done

echo "Checking tools..."
test -x "$PREFIX/mingw/usr/bin/x86_64-w64-mingw32-gcc-win32"
test -x "$PREFIX/mingw/usr/bin/x86_64-w64-mingw32-objdump"
test -x "$PREFIX/wabt/usr/bin/wasm2c"
test -f "$PREFIX/wabt/usr/include/wasm-rt.h"
test -f "$PREFIX/wabt/usr/src/wasm2c/wasm-rt-impl.c"
test -f "$PREFIX/wabt/usr/lib/x86_64-linux-gnu/libwasm-rt-impl.a"

echo "Toolchain ready under $PREFIX"
echo "  gcc:  $PREFIX/mingw/usr/bin/x86_64-w64-mingw32-gcc-win32"
echo "  wasm2c: $PREFIX/wabt/usr/bin/wasm2c"
echo "  cc1 libs: $PREFIX/libs/usr/lib/x86_64-linux-gnu"
echo
echo "The build tool finds these defaults: ~/.local/mingw and ~/.local/wabt."
echo "For a custom prefix, pass MINGW_BIN, WABT_ROOT, and EXTRA_LD to the tool."