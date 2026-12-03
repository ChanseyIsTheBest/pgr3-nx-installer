#!/usr/bin/env bash
# pgr3-nx-installer (2026-12-03; blur-nx-installer's wasm/src/bink/build.sh, credit blur-nx-installer, rr6-nx-installer
# and culdcept-nx-installer): builds wasm/music.mjs + wasm/music.wasm, FFmpeg's WMA and MP3 decoders for the songs'
# Ogg Opus re-encode (lib/music.js), from:
#   music_wasm.c  this folder: the exports (music_open, music_decode, music_pcm, music_channels, music_rate, music_close,
#                 music_malloc, music_free, music_version)
#   FFmpeg 4.4    pgr3-nx's sdk/thirdparty/FFmpeg (FFMPEG_SRC), configured out of its tree (BUILD) with the ASF and MP3
#                 demuxers, the MPEG audio parser and the WMA v1 / v2 and float MP3 decoders only: no assembly, no
#                 threads, no programs (LGPL-2.1-or-later); wmadec_eof.patch applied to the WMA decoder
#                 (its start and end as later FFmpeg has them)
#
#   EMSDK       an emsdk folder (used when emcc is not on PATH; default: D:/sonic adventure 2/_tools/emsdk)
#   FFMPEG_SRC  FFmpeg's source (default: D:/projectgothamracing3/pgr3-nx/sdk/thirdparty/FFmpeg)
#   BUILD       the build folder (default: D:/projectgothamracing3/build_wasm_music; no spaces)
#   MAKE        make (default: devkitPro's MSYS2 make)
#   OUT         output folder (default: the installer's wasm/)
#   JOBS        make's parallel jobs (default: 8)
# usage: wasm/src/music/build.sh   (Git Bash)
set -eu
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INSTALLER=$(cd "$HERE/../../.." && pwd)
OUT=${OUT:-$INSTALLER/wasm}
FFMPEG_SRC=${FFMPEG_SRC:-/d/projectgothamracing3/pgr3-nx/sdk/thirdparty/FFmpeg}
BUILD=${BUILD:-/d/projectgothamracing3/build_wasm_music}
MAKE=${MAKE:-/c/devkitPro/msys2/usr/bin/make}

if ! command -v emcc >/dev/null 2>&1; then
  EMSDK=${EMSDK:-"D:/sonic adventure 2/_tools/emsdk"}
  command -v cygpath >/dev/null 2>&1 && EMSDK=$(cygpath -u "$EMSDK")
  [ -f "$EMSDK/.emscripten" ] || { echo "emcc not found and no emsdk at $EMSDK: set EMSDK" >&2; exit 1; }
  export EM_CONFIG="$EMSDK/.emscripten"
  for d in "$EMSDK"/python/*/ "$EMSDK"/node/*/; do PATH="$d:$PATH"; done
  PATH="$EMSDK/upstream/emscripten:$PATH"
  export PATH
fi
echo "emcc: $(emcc --version | head -1)"

# pgr3-nx's FFmpeg folder holds the SDK's own config.h, so configure will not build out of its tree: a copy of the
# source in $BUILD/src without it, configured in place.
if [ ! -f "$BUILD/src/configure" ]; then
  mkdir -p "$BUILD"
  cp -r "$FFMPEG_SRC" "$BUILD/src"
  rm -f "$BUILD/src/config.h"
fi
# FFmpeg 4.4's WMA decoder gives 2 frames of its delay (4,096 samples at 44.1 kHz) before the song and drops its last
# frame; later FFmpeg skips the one and returns the other (wmadec_eof.patch, as FFmpeg 5's wmadec.c has it), as the
# ffmpeg pgr3-nx's tools/pgr3_music_opus.py ran does. The two files and the patch as LF first (a Windows checkout may
# have any of them as CRLF).
if ! grep -q eof_done "$BUILD/src/libavcodec/wmadec.c"; then
  sed -i 's/\r$//' "$BUILD/src/libavcodec/wmadec.c" "$BUILD/src/libavcodec/wma.h"
  sed 's/\r$//' "$HERE/wmadec_eof.patch" | patch -d "$BUILD/src" -p1
fi
mkdir -p "$BUILD/tmp"
export TMPDIR="$BUILD/tmp"  # configure's own test files (Windows' %TEMP% loses its backslashes in Git Bash)
cd "$BUILD/src"
FFMPEG_SRC="$BUILD/src"
BUILD="$BUILD/src"
if [ ! -f ffbuild/config.mak ]; then
  ./configure --target-os=none --arch=x86_32 --enable-cross-compile --cc=emcc --cxx=em++ \
    --ar=emar --ranlib=emranlib --nm=emnm --dep-cc=emcc \
    --disable-x86asm --disable-inline-asm --disable-asm --disable-stripping --disable-programs --disable-doc \
    --disable-debug --disable-runtime-cpudetect --disable-autodetect --disable-network --disable-pthreads \
    --disable-w32threads --disable-os2threads --disable-everything \
    --enable-decoder=wmav1,wmav2,mp3float --enable-demuxer=asf,mp3 --enable-parser=mpegaudio \
    --disable-avdevice --disable-swresample --disable-swscale --disable-postproc \
    --disable-avfilter --extra-cflags="-O3"
fi
"$MAKE" -j"${JOBS:-8}" libavformat/libavformat.a libavcodec/libavcodec.a libavutil/libavutil.a

emcc -O3 -I"$BUILD" -I"$FFMPEG_SRC" "$HERE/music_wasm.c" "$BUILD/libavformat/libavformat.a" \
  "$BUILD/libavcodec/libavcodec.a" "$BUILD/libavutil/libavutil.a" \
  -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker,node -s ALLOW_MEMORY_GROWTH=1 \
  -s EXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32 -s EXPORT_NAME=createMusicModule -o "$OUT/music.mjs"
ls -la "$OUT/music.mjs" "$OUT/music.wasm"
