# macOS AVIF decoding with ImageIO

On an Apple M1 Max running macOS 27.0.1, the extension's native codec returned CPU pixels in **3.38 ms** on a warm decode. Apple ImageIO and Core Graphics took **13.01 ms** for the same 768 × 576 AVIF. The decoded alpha channels matched exactly. The largest RGB difference was 2 levels out of 255, with a mean absolute difference of 0.2111.

| AVIF decoder | First decode in process, median (ms) | Warm decode, median (ms) |
| --- | ---: | ---: |
| Shipped libavif, dav1d and native color conversion | 3.87 | 3.38 |
| Apple ImageIO and Core Graphics | 129.69 | 13.01 |

Both paths ran in the same standalone executable and read the same 20,492 encoded bytes from memory. Each call created a decoder or image source and a fresh bottom-up premultiplied RGBA8 output. The first-decode measurements include any first-use framework initialization. The ImageIO path wrapped the input without copying, created a CGImage, then drew it into an sRGB bitmap context to force decoding and obtain the CPU pixels. The extension used its shipped C++ decoder and archives. Timings stop when the decoded bytes are ready. File reads, Defold's scheduler, Lua callbacks and GPU upload are outside this harness. [Apple ImageIO reference](https://developer.apple.com/documentation/imageio/cgimagesourcecreateimageatindex%28_%3A_%3A_%3A%29)

Six fresh process launches alternated which backend ran first. Each process measured one first decode per backend and 31 further decodes, alternating backend order on each iteration. Warm figures are the median of the six within-process medians. These are measurements of one SDR image and one macOS version. The extension's production macOS path uses libavif and dav1d.

| Launch | Extension first (ms) | ImageIO first (ms) | Extension warm median (ms) | ImageIO warm median (ms) |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 5.144 | 173.335 | 3.396 | 13.124 |
| 2 | 3.869 | 129.556 | 3.456 | 12.894 |
| 3 | 3.892 | 125.204 | 3.445 | 12.746 |
| 4 | 3.660 | 129.831 | 3.324 | 12.935 |
| 5 | 3.691 | 130.708 | 3.369 | 13.075 |
| 6 | 3.863 | 127.473 | 3.330 | 13.281 |

## Process memory

Each measurement launched a fresh copy of the same executable with both decoders linked. The control loaded the 20,492 input bytes and took the same snapshots without decoding. The other processes ran one backend each, allocating a fresh output on each of 32 sequential decodes. Both produced a 768 × 576 buffer of 1,769,472 bytes. The table shows median process resident memory in MiB across three launches per row.

| Decoder | Before first decode | First output live | First peak | After first free | Peak across 32 | After last free |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Input-loaded control | 5.66 | 5.66 | 5.66 | 5.66 | 5.66 | 5.66 |
| Shipped codec | 5.66 | 10.88 | 10.88 | 10.88 | 14.66 | 14.66 |
| Apple ImageIO | 5.66 | 22.78 | 22.88 | 21.17 | 30.44 | 24.75 |

Current and peak RSS come from Darwin's `MACH_TASK_BASIC_INFO` for the calling process. The live snapshot includes a completed output after decoder teardown and autorelease pool drainage. After-free readings follow `free()` and 250 ms of idle time. These readings include allocator pages and framework caches that macOS can retain. Peak RSS across 32 decodes ranged from **11.11–17.19 MiB** for the shipped codec and **28.58–31.42 MiB** for ImageIO. Separate Apple media services, Defold and GPU allocations lie outside this process measurement.

## Reproduce

Run from the project root on Apple Silicon with Xcode and access to macOS media services. The harness detects an untouched bitmap destination and checks output dimensions, RGB and alpha differences.

```sh
clang++ -std=c++17 -Os -fobjc-arc -Wl,-dead_strip -Iextension-avif/include \
  benchmark/apple_imageio.mm extension-avif/src/decode.cpp \
  extension-avif/lib/arm64-osx/libavif.a extension-avif/lib/arm64-osx/libdav1d.a extension-avif/lib/arm64-osx/libyuv.a \
  -framework Foundation -framework CoreGraphics -framework ImageIO \
  -o /tmp/extension-avif-imageio-bench
for order in extension-first imageio-first extension-first imageio-first extension-first imageio-first; do
    /tmp/extension-avif-imageio-bench example/assets/ridgeline.avif "$order" || exit 1
done

for method in rss-baseline rss-extension rss-imageio rss-imageio rss-baseline rss-extension rss-extension rss-imageio rss-baseline; do
    /tmp/extension-avif-imageio-bench example/assets/ridgeline.avif "$method" || exit 1
done
```
