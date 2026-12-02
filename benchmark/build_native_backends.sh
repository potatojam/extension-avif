#!/bin/sh
# Build the Apple Silicon comparison binaries from local upstream source trees.
set -eu
if [ "$#" -ne 2 ]; then
    echo "Usage: sh benchmark/build_native_backends.sh SOURCE_DIRECTORY OUTPUT_DIRECTORY" >&2
    exit 1
fi

root=$(cd "$(dirname "$0")/.." && pwd)
src=$(cd "$1" && pwd)
mkdir -p "$2"
out=$(cd "$2" && pwd)
# Pin the untrimmed, four-converter control used for the published comparison.
mkdir -p "$out/baseline"
git -C "$root" archive 16fe41a403a8f5dc5744ab62bc0462153ea833eb -- \
    extension-avif/src extension-avif/include extension-avif/lib/arm64-osx | tar -xf - -C "$out/baseline"
ext="$out/baseline/extension-avif"
lib="$ext/lib/arm64-osx"
flags='-Os -DNDEBUG -ffunction-sections -fdata-sections'
avif_flags="$flags -include \"$root/tools/avif_scale_namespace.h\""
jobs=${JOBS:-4}

configure() {
    cmake -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.10 \
        -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 \
        -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
        "-DCMAKE_C_FLAGS_RELEASE=$flags" "-DCMAKE_CXX_FLAGS_RELEASE=$flags" "$@"
}

link_bench() {
    name=$1
    shift
    xcrun clang++ -std=c++11 -Os -arch arm64 -mmacosx-version-min=11.0 -Wl,-dead_strip \
        "-I$ext/src" "-I$ext/include" "$root/benchmark/native_backends.cpp" "$@" -o "$out/$name"
    xcrun strip -x "$out/$name"
}

link_bench dav1d "$ext/src/decode.cpp" "$lib/libavif.a" "$lib/libdav1d.a" "$lib/libyuv.a"
link_bench dav1d-masked -DAVIF_BENCH_MASK_DAV1D_ASM "$ext/src/decode.cpp" \
    "$lib/libavif.a" "$lib/libdav1d.a" "$lib/libyuv.a"

cat > "$out/arm64.ini" <<'INI'
[binaries]
c = '/usr/bin/clang'
cpp = '/usr/bin/clang++'
ar = '/usr/bin/ar'
strip = '/usr/bin/strip'
[host_machine]
system = 'darwin'
cpu_family = 'aarch64'
cpu = 'aarch64'
endian = 'little'
[properties]
needs_exe_wrapper = true
[built-in options]
c_args = ['-Os', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-arch', 'arm64', '-mmacosx-version-min=11.0']
c_link_args = ['-arch', 'arm64', '-mmacosx-version-min=11.0']
INI
"${MESON:-meson}" setup "$out/trim" "$src/dav1d" --cross-file="$out/arm64.ini" --buildtype=minsize \
    --default-library=static -Dbitdepths=8,16 -Dtrim_dsp=true -Db_staticpic=true -Dlogging=false \
    -Denable_tools=false -Denable_examples=false -Denable_docs=false -Denable_tests=false
ninja -C "$out/trim" -j "$jobs"
link_bench dav1d-trimmed "$ext/src/decode.cpp" "$lib/libavif.a" "$out/trim/src/libdav1d.a" "$lib/libyuv.a"

configure -S "$src/libgav1" -B "$out/gav1-build" -DLIBGAV1_THREADPOOL_USE_STD_MUTEX=1 \
    -DLIBGAV1_ENABLE_EXAMPLES=OFF -DLIBGAV1_ENABLE_TESTS=OFF -DLIBGAV1_MAX_BITDEPTH=12
cmake --build "$out/gav1-build" -j "$jobs"
configure -S "$src/aom" -B "$out/aom-build" -DCONFIG_AV1_ENCODER=0 -DCONFIG_AV1_DECODER=1 \
    -DENABLE_EXAMPLES=OFF -DENABLE_DOCS=OFF -DENABLE_TESTDATA=OFF -DENABLE_TESTS=OFF \
    -DENABLE_TOOLS=OFF -DCONFIG_PIC=1
cmake --build "$out/aom-build" --target aom -j "$jobs"

for codec in gav1 aom; do
    if [ "$codec" = gav1 ]; then
        choice=LIBGAV1
        set -- -DAVIF_CODEC_LIBGAV1=SYSTEM "-DLIBGAV1_INCLUDE_DIR=$src/libgav1/src" \
            "-DLIBGAV1_LIBRARY=$out/gav1-build/libgav1.a" -DAVIF_CODEC_AOM=OFF
    else
        choice=AOM
        set -- -DAVIF_CODEC_AOM=SYSTEM "-DAOM_INCLUDE_DIR=$src/aom" "-DAOM_LIBRARY=$out/aom-build/libaom.a" \
            -DAVIF_CODEC_AOM_ENCODE=OFF -DAVIF_CODEC_AOM_DECODE=ON -DAVIF_CODEC_LIBGAV1=OFF
    fi
    configure -S "$src/libavif" -B "$out/avif-$codec" "-DCMAKE_C_FLAGS_RELEASE=$avif_flags" \
        "-DCMAKE_CXX_FLAGS_RELEASE=$avif_flags" -DAVIF_CODEC_DAV1D=OFF -DAVIF_LIBYUV=OFF \
        -DAVIF_LIBSHARPYUV=OFF -DAVIF_BUILD_APPS=OFF -DAVIF_BUILD_TESTS=OFF "$@"
    cmake --build "$out/avif-$codec" --target avif -j "$jobs"
    sed "s/d->codecChoice = AVIF_CODEC_CHOICE_DAV1D;/d->codecChoice = AVIF_CODEC_CHOICE_$choice;/" \
        "$ext/src/decode.cpp" > "$out/$codec.cpp"
    link_bench "$codec" "$out/$codec.cpp" "$out/avif-$codec/libavif_internal.a" \
        "$out/$codec-build/lib$codec.a" "$lib/libyuv.a"
done

mkdir -p "$out/tenbit"
cp "$ext/src/decode.cpp" "$ext/src/convert_native.h" "$out/tenbit/"
patch -s "$out/tenbit/convert_native.h" < "$root/benchmark/native_10bit.patch"
link_bench dav1d-10bit "$out/tenbit/decode.cpp" "$lib/libavif.a" "$lib/libdav1d.a" "$lib/libyuv.a"

ext="$root/extension-avif"
lib="$ext/lib/arm64-osx"
link_bench dav1d-current "$ext/src/decode.cpp" "$lib/libavif.a" "$lib/libdav1d.a" "$lib/libyuv.a"
