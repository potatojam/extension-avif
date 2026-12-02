# Native decoder size, speed, and resident memory

The native extension uses dav1d for AV1. The original four libyuv functions for common 8-bit textures reduced the example's decode time on an Apple M1 Max from **5.30 to 3.35 ms** and the 4:2:0 fixture from **5.07 to 2.34 ms**. They added **19,088 bytes** to a stripped decoder executable. Enabling libavif's full libyuv integration added **78,960 bytes**. The extension now also trims redundant dav1d kernels and uses a fifth libyuv entry point for opaque 10-bit 4:2:0. [Timing, RSS and linked size for the shipped changes](native-alternatives.md#shipped-native-changes)

## Decode measurements

Apple M1 Max, macOS 27.0.1, Apple Clang 21, 2026-12-02. Each process loaded the encoded AVIF once, timed its first decode, then timed 31 additional decodes. Each iteration created a new single-threaded decoder and produced premultiplied RGBA8. The table gives the median of three process medians, with converter order rotated between runs. Times cover parse, AV1 decode, RGBA allocation/conversion and decoder teardown. File reads, GPU uploads, the Defold frame loop and output file writes fall outside the timer.

| Fixture | Portable libavif (ms) | Extension adapter (ms) | Full libyuv (ms) | Peak RSS, portable / adapter / full (MiB) |
|---|---:|---:|---:|---:|
| 248 × 248, 4:4:4 badge with alpha | 2.35 | 1.97 | 2.00 | 5.17 / 5.16 / 5.20 |
| 768 × 576, 4:4:4 example with alpha | 5.30 | 3.35 | 3.36 | 14.25 / 14.34 / 14.33 |
| 432 × 768, 4:2:0 background | 5.07 | 2.34 | 2.29 | 7.34 / 7.39 / 7.41 |
| 1022 × 1817, 4:4:4 background | 19.22 | 12.46 | 12.69 | 18.08 / 18.08 / 18.11 |

First decode of the included example took 5.92 / 3.95 / 3.93 ms respectively. Conversion alone took 2.07 / 0.17 / 0.17 ms on warm runs. RSS is the process high-water mark including allocator arenas, codec buffers and output. Small differences varied between launches. These measurements cover arm64 macOS. Other CPUs select their available kernels at runtime.

| Stripped Mach-O harness | Bytes | gzip -9 equivalent, bytes |
|---|---:|---:|
| Portable libavif | 881,848 | 416,800 |
| Extension adapter | 900,936 | 423,722 |
| Full libyuv integration | 960,808 | 443,371 |

The adapter wrote byte-identical RGBA to full libyuv on all four images. The signed destination stride puts the first displayed scanline at the end of the Defold buffer when needed, saving a row-flip pass. Bilinear 4:2:0 conversion uses row scratch storage. The new 10-bit path uses the same range and matrix checks as the 8-bit path and requires opaque 4:2:0 with unspecified chroma positioning. Other 10-bit formats, 12-bit input, 4:2:2, monochrome, unsupported matrices, explicit 4:2:0 chroma siting and transforms that require a temporary RGBA image use libavif's portable conversion.

## Reproduce on an Apple Silicon Mac

From the project root, build both local converters. The checked-in archives suffice.

```sh
bench_dir=$(mktemp -d)
codec_dir=extension-avif/lib/arm64-osx
for mode in portable compact; do
    if [ "$mode" = compact ]; then
        clang++ -std=c++11 -Os -arch arm64 -mmacosx-version-min=11.0 -Wl,-dead_strip \
            -Iextension-avif/include -DAVIF_BENCH_NATIVE_CONVERSION benchmark/native_decode.cpp \
            "$codec_dir/libavif.a" "$codec_dir/libdav1d.a" "$codec_dir/libyuv.a" -o "$bench_dir/$mode"
    else
        clang++ -std=c++11 -Os -arch arm64 -mmacosx-version-min=11.0 -Wl,-dead_strip \
            -Iextension-avif/include benchmark/native_decode.cpp \
            "$codec_dir/libavif.a" "$codec_dir/libdav1d.a" -o "$bench_dir/$mode"
    fi
    strip -x "$bench_dir/$mode"
    "$bench_dir/$mode" example/assets/ridgeline.avif 31 "$bench_dir/$mode.rgba"
done
```

For the full libyuv control, first run `python3 tools/build_codecs.py --platform arm64-osx` to populate the pinned sources. Keep the same dav1d archive and compile flags.

```sh
work="$PWD/build/avif-codecs"
prefix="$work/arm64-osx/prefix"
yuv_src="$work/src/libyuv-644251f252a84bf8ce91ff0aca86a9b16b069ab8"
flags='-Os -DNDEBUG -ffunction-sections -fdata-sections -arch arm64 -mmacosx-version-min=11.0'
cmake -S "$work/src/libavif" -B "$bench_dir/yuv" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 -DCMAKE_C_FLAGS_RELEASE="$flags" -DCMAKE_CXX_FLAGS_RELEASE="$flags" \
    -DAVIF_CODEC_DAV1D=SYSTEM -DDAV1D_LIBRARY="$prefix/lib/libdav1d.a" -DDAV1D_INCLUDE_DIR="$prefix/include" \
    -DAVIF_LIBYUV=LOCAL -DFETCHCONTENT_SOURCE_DIR_LIBYUV="$yuv_src" -DAVIF_CODEC_AOM=OFF \
    -DAVIF_LIBSHARPYUV=OFF -DAVIF_BUILD_APPS=OFF -DAVIF_BUILD_TESTS=OFF
cmake --build "$bench_dir/yuv" --target avif
for target in native_decode native_pixels; do
    clang++ -std=c++11 -Os -arch arm64 -mmacosx-version-min=11.0 -Wl,-dead_strip \
        -Iextension-avif/include "benchmark/$target.cpp" "$bench_dir/yuv/libavif_internal.a" \
        "$codec_dir/libdav1d.a" "$bench_dir/yuv/_deps/libyuv-build/libyuv.a" -o "$bench_dir/$target"
    strip -x "$bench_dir/$target"
done
"$bench_dir/native_decode" example/assets/ridgeline.avif 31 "$bench_dir/full.rgba"
cmp "$bench_dir/compact.rgba" "$bench_dir/full.rgba"
"$bench_dir/native_pixels"
```

The pixel test passed on arm64 macOS and under x86-64 Rosetta. It compares 1,080 8-bit and 180 opaque 10-bit combinations against upstream libavif with full libyuv, each with both signs of the destination stride. It exercises padded input rows, crop offsets, output guards, odd widths and single-pixel images. Ten additional cases verify that the adapter defers to the portable path.

The two game fixtures came from the January badge and portrait background in Domino Merge. Their SHA-256 digests begin with `9ef290373f17` and `454143921d8e`. The 4:2:0 variant used FFmpeg 8.0 with `-vf scale=432:768 -pix_fmt yuv420p -c:v libaom-av1 -still-picture 1 -cpu-used 8 -crf 38`. Supply a local image in place of the example to run the same harness on other art.
