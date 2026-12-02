# Native AVIF decoder alternatives

Both native Lua APIs use libavif 1.4.2 and dav1d 1.5.4. On an Apple M1 Max, dav1d had the lowest warm latency and peak process RSS of the three AV1 decoders tested on every image.

## Shipped native changes

All ten packaged native targets enable dav1d's `trim_dsp` and use libyuv's `I010ToARGBMatrixFilter` for eligible opaque 10-bit 4:2:0 input. The converter writes the final RGBA8 rows in the requested orientation. The original build in these comparisons is commit `16fe41a`.

| Apple M1 Max input | Warm decode before → after (ms) | Peak process RSS before → after (MiB) |
|---|---:|---:|
| Seine, 1280 × 960, opaque 10-bit 4:2:0 | **20.05 → 5.61** | **12.77 → 12.78** |
| Ridgeline, 768 × 576, 8-bit 4:4:4 + alpha | 3.31 → 3.27 | 11.66 → 11.66 |
| Kodak 23, 768 × 512, opaque 8-bit 4:2:0 | 2.81 → 2.86 | 7.66 → 7.67 |

These are standalone end-to-end software decodes into premultiplied RGBA. Each value is the median of five fresh processes. Each process timed 21 warm decodes and sampled its RSS high-water mark with the last output still live. The 10-bit case took 72% less time and needed no additional full-image RGBA allocation. [Raw samples, series `release`](native_backends_results.csv)

The stripped arm64 macOS Defold 1.14.1 release engine shrank from **4,805,336 to 4,740,136 bytes**. These native changes reduced the all-ABI dependency ZIP from **7,469,280 to 7,111,910 bytes**, before subsequent changes to the downloadable web decoder. The table gives matched link measurements for the native decoder alone. Each pair exports the same RGBA entry point and uses the same linker settings.

| Stripped decoder library | Before (bytes) | After (bytes) | Change (bytes) |
|---|---:|---:|---:|
| Android armv7 | 822,640 | 757,436 | −65,204 |
| Android arm64 | 856,656 | 798,432 | −58,224 |
| Android x86-64 | 1,768,592 | 1,692,320 | −76,272 |
| iOS arm64 | 906,432 | 840,640 | −65,792 |
| iOS arm64 simulator | 897,104 | 830,800 | −66,304 |
| macOS arm64 | 897,152 | 830,848 | −66,304 |
| macOS x86-64 | 1,839,080 | 1,760,896 | −78,184 |
| Linux arm64 | 847,896 | 790,264 | −57,632 |
| Linux x86-64 | 1,778,048 | 1,779,440 | +1,392 |
| Windows x86-64 | 2,030,592 | 2,034,688 | +4,096 |

The rebuilt arm64 macOS Defold engine passed the pixel, GUI and resource texture regression scene with the 8-bit gallery image and again with the 10-bit Seine image. Both Mac architectures passed 1,260 synthetic cases against upstream libavif with full libyuv, including both output orientations. The rebuilt decoder also matched the original RGBA bytes on all 72 tracked Domino Merge and Color 10×10 assets. [Pixel test](native_pixels.cpp)

Seven encoded fixtures covered 8-, 10- and 12-bit input, alpha, grid assembly and rotation. Full RGBA hashes passed on macOS arm64, macOS x86-64 under Rosetta, the arm64 iOS simulator, the arm64 Android emulator, both Linux ABIs in containers and Windows x64 under Wine. The Android armv7 and x86-64 archives also passed in NDK executables statically linked with Android's Bionic runtime. The armv7 test ran on an emulated 32-bit Cortex-A15 with a Linux kernel, and x86-64 ran in a Linux VM. The arm64 iOS device build was cross-linked. The paired iPhone was disconnected. [Decoder entry point](../extension-avif/src/decode.cpp)

In the preceding 515,949-byte web decoder, enabling and disabling `trim_dsp` produced identical WASM. The native 10-bit converter is excluded from the downloadable module. Its current size comes from a separate round of WASM-specific changes. [WASM sizes and audit](size.md#downloadable-decoder)

## What the games use

The Domino Merge and Color 10×10 checkouts each contain 36 tracked AVIF files. All 72 have distinct file hashes and 8-bit, AV1 High-profile 4:4:4 color. Each game has 24 opaque images and 12 with a separate alpha item. FFprobe identified the color profile and libavif confirmed the depth, subsampling and alpha. Jigsaw Solitaire's Drop exporter explicitly writes 8-bit 4:4:4. Its exporter was inspected separately from the 72 files.

This matters for hardware eligibility. NVIDIA documents AV1 Main-profile decoding, and Android's CrabbyAvif system backend prefers hardware only for certain Main-profile images. A hardware path with those limits would handle **zero of the 72 files**. The gallery's 768 × 576 ridgeline is also High-profile 4:4:4 with a monochrome alpha item. [NVIDIA decoder capabilities](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvdec-video-decoder-api-prog-guide/index.html) · [Android backend selection](https://github.com/webmproject/CrabbyAvif/blob/4b2217d759e2c40f295f55ae0ce9362531bedcf1/src/codecs/android_mediacodec.rs#L363-L445)

## Software decoding on the M1 Max

Each cell gives **warm decode time in milliseconds / peak process RSS in MiB**. Each backend uses the same libavif container reader and the extension's bottom-up premultiplied RGBA8 output. The last column masks dav1d's CPU-dispatched assembly while keeping the original color converter active.

| Input | Original dav1d | libgav1 0.20.0 | libaom 3.14.1, decoder only | dav1d assembly masked |
|---|---:|---:|---:|---:|
| Ridgeline, 768 × 576, 8-bit 4:4:4 + alpha | **3.31 / 11.64** | 5.06 / 14.25 | 6.10 / 27.88 | 8.16 / 11.61 |
| Kodak 23, 768 × 512, 8-bit 4:2:0 | **2.82 / 7.66** | 4.43 / 8.94 | 5.07 / 14.58 | 12.06 / 7.61 |
| Kodak 23 enlarged, 1920 × 1280, 8-bit 4:2:0 | **9.98 / 18.06** | 14.70 / 23.61 | 13.78 / 53.97 | 81.94 / 18.05 |
| Cosmos, 1024 × 428, 10-bit 4:4:4 | **7.00 / 10.00** | 9.02 / 11.50 | 11.13 / 18.91 | 17.81 / 9.89 |
| Seine enlarged, 1280 × 960, 10-bit 4:2:0 | **20.10 / 12.78** | 22.00 / 16.34 | 23.92 / 36.03 | 40.55 / 12.66 |

First decode of the gallery image was 3.91 ms with dav1d, 5.73 ms with libgav1 and 7.58 ms with libaom. On all eight validation fixtures the three backends, the assembly-masked control and the trim-only build produced byte-identical RGBA. The extra fixtures exercise a five-tile grid, 12-bit input and rotated color with alpha. Both alternative backends and both optimizations matched the original decoder on every byte of the 72 game images. [Raw timing and RSS samples](native_backends_results.csv)

Apple ImageIO is another option when relying on the OS is desirable. In the previous matched test it took **13.01 ms** warm against **3.38 ms** for the extension on the same gallery image. Peak RSS across 32 sequential decodes was **30.44 vs 14.66 MiB**. Those absolute RSS values come from a different executable with Apple frameworks linked. [ImageIO methodology, pixel differences and results](apple_imageio.md)

### Binary size and SIMD

The engine figures below are comparable local Defold 1.14.1 arm64 macOS release links with both Lua APIs and identical SDK, linker and stripping options. The small executable is the standalone benchmark linked with `-Os -Wl,-dead_strip`. Both use `strip -x`. File sizes include everything linked into that executable.

| Variant | Standalone executable (bytes) | Defold engine (bytes) | Engine change from original configuration |
|---|---:|---:|---:|
| Original dav1d configuration | 902,344 | 4,805,336 | — |
| libgav1 | 1,103,160 | 5,007,128 | +201,792 |
| libaom, encoder disabled | 1,349,776 | 5,254,472 | +449,136 |
| dav1d with `-Dtrim_dsp=true` | 836,016 | 4,738,968 | **−66,368** |
| Original dav1d + one 10-bit converter | 903,432 | 4,806,472 | **+1,136** |
| Trimmed dav1d + one 10-bit converter (shipped) | 837,104 | 4,740,136 | **−65,200** |

All ten shipped native ABI archives contained dav1d SIMD kernels and libyuv SIMD color-conversion rows. The six ARM variants contained NEON. Windows, Linux, Android and macOS x86-64 contained SSSE3, AVX2 and AVX-512 Ice Lake dav1d routines, plus AVX2 libyuv rows. The CPU and codec build determine which routines run. On the M1 Max, masking dav1d assembly changed the gallery from 3.31 to 8.16 ms, and the large 4:2:0 image from 9.98 to 81.94 ms. [dav1d](https://www.videolan.org/projects/dav1d.html) · [libgav1 SIMD support](https://chromium.googlesource.com/codecs/libgav1/+/refs/heads/main/README.md)

The project's Meson build type is `minsize`. In dav1d 1.5.4 the default `trim_dsp=if-release` enables trimming only for `release`. Setting it explicitly lets the compiler discard routines superseded by instructions guaranteed by the target. Optional CPU upgrades still dispatch at runtime. Across the five M1 fixtures, original and trim-only warm timing ranges overlapped on every fixture. The gallery measured 3.31 vs 3.36 ms and 11.64 vs 11.66 MiB peak RSS. [dav1d build condition](https://github.com/videolan/dav1d/blob/1.5.4/meson.build#L82-L85) · [CPU dispatch implementation](https://github.com/videolan/dav1d/blob/1.5.4/src/cpu.h#L124-L133)

I also cross-linked the native RGBA entry point into a stripped shared library for each ABI. Each pair uses the same platform compiler, container reader and color converter. The Linux and Android pairs use the project's ELF archive pruning. Absolute sizes include platform runtime and format overhead. Compare the two builds within a row. These are **link measurements**. M1 macOS supplied the runtime timings.

| Shared library target | Original configuration (bytes) | Trim only (bytes) | Saved (bytes) |
|---|---:|---:|---:|
| Android armv7 | 822,568 | 754,404 | 68,164 |
| Android arm64 | 856,640 | 792,800 | 63,840 |
| Android x86-64 | 1,768,576 | 1,684,832 | 83,744 |
| iOS arm64 | 906,432 | 840,608 | 65,824 |
| iOS arm64 simulator | 897,096 | 830,760 | 66,336 |
| macOS arm64 | 897,144 | 830,808 | 66,336 |
| macOS x86-64 | 1,839,080 | 1,756,744 | 82,336 |
| Linux arm64 | 847,896 | 784,760 | 63,136 |
| Linux x86-64 | 1,778,048 | 1,772,416 | 5,632 |
| Windows x86-64 | 2,030,592 | 2,027,520 | 3,072 |

The Android armv7 measurement used the project's NDK r27 toolchain, which defines NEON for that target. A distribution that promises support for non-NEON armv7 devices would need a matching compiler baseline before applying this setting. [Android NDK NEON support](https://developer.android.com/ndk/guides/cpu-arm-neon)

### One extra SIMD converter for 10-bit 4:2:0

The original fast converter handles common 8-bit images. On the opaque 10-bit 4:2:0 Seine fixture, generic YUV-to-RGBA conversion dominated the decode. The isolated test added libyuv's `I010ToARGBMatrixFilter` for opaque 10-bit 4:2:0 with supported matrix/range and unspecified chroma positioning. It writes directly into the final bottom-up destination.

| 1280 × 960 Seine, separate matched run | Warm (ms) | Peak RSS (MiB) |
|---|---:|---:|
| Original converter | 20.53 | 12.77 |
| One additional libyuv function | **5.69** | **12.77** |
| Full libavif/libyuv integration | 5.78 | 12.80 |

The narrow implementation matched full libyuv byte-for-byte on this image. Against the original portable converter, the maximum RGB difference was **2/255**, mean absolute difference **0.64/255**, and alpha matched exactly. All seven other validation fixtures matched the original implementation byte-for-byte, including the 10-bit 4:4:4 fixture. All 72 game assets use the existing 8-bit converter. Enabling all of libyuv added 59,912 bytes to the standalone executable. [Isolated converter patch](native_10bit.patch) · [Raw conversion series](native_backends_results.csv)

## Hardware decoding and native textures

Hardware AV1 decoders consume a coded AV1 image or tile. An AVIF reader still has to resolve the primary image, auxiliary alpha, grids, crop and orientation. Hardware typically returns YUV surfaces such as NV12 or P010. For `avif.load_texture()`, the promising path is to keep those surfaces on the GPU and convert into a Defold-owned RGBA texture. For `avif.decode()`, the Lua contract requires accessible, premultiplied RGBA bytes, including conversion and any required CPU transfer. The hardware decoder, color-conversion pass and texture submission are separate costs. [AVIF image and alpha specification](https://aomediacodec.github.io/av1-avif/v1.2.0.html) · [NVIDIA surface and post-processing model](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvdec-video-decoder-api-prog-guide/index.html)

| Platform | Available path | What determines eligibility |
|---|---|---|
| macOS and iOS | VideoToolbox AV1 decode. Core Video can expose compatible pixel-buffer planes to Metal. | Apple documents AV1 hardware in M3 Macs and A17 Pro iPhones. On the M1 Max, `VTIsHardwareDecodeSupported('av01')` returned false, with H.264 and HEVC returning true. On newer devices, require hardware when creating the session and verify its acceleration property for the input format. [M3](https://www.apple.com/newsroom/2023/10/apple-unveils-m3-m3-pro-and-m3-max-the-most-advanced-chips-for-a-personal-computer/) · [A17 Pro](https://www.apple.com/newsroom/2023/09/apple-unveils-iphone-15-pro-and-iphone-15-pro-max/) · [VideoToolbox session property](https://developer.apple.com/documentation/videotoolbox/kvtdecompressionpropertykey_usinghardwareacceleratedvideodecoder) · [Core Video texture import](https://developer.apple.com/documentation/corevideo/cvmetaltexturecachecreatetexturefromimage%28_%3A_%3A_%3A_%3A_%3A_%3A_%3A_%3A_%3A%29) |
| Android | Platform `ImageDecoder` or a selected `MediaCodec` with a surface. Google's CrabbyAvif provides a working AVIF-to-MediaCodec integration. | Android lists 8-bit baseline AVIF decode from Android 12 and optional 10-bit support. OS format support alone does not establish hardware use. CrabbyAvif's normal app build prefers the system dav1d decoder by name, then tries the MIME type. Its Android system build can prefer hardware for 8-bit profile-0 color items, and its implemented output uses byte buffers. A texture path needs surface integration and confirmation of the selected codec. [Android formats](https://developer.android.com/media/platform/supported-formats) · [MediaCodecInfo](https://developer.android.com/reference/android/media/MediaCodecInfo#isHardwareAccelerated()) · [CrabbyAvif selection and output configuration](https://github.com/webmproject/CrabbyAvif/blob/4b2217d759e2c40f295f55ae0ce9362531bedcf1/src/codecs/android_mediacodec.rs#L363-L496) |
| Windows | D3D11/D3D12 video or vendor APIs, with a compatible path from the decoded surface to the engine renderer. | Query the adapter's AV1 decode profile and output format. The project's Windows test machine has a GeForce GTX 1660 Ti. NVIDIA's Turing generation lacks AV1 decode. Supported newer devices expose AV1 Main profile. [D3D11 format query](https://learn.microsoft.com/en-us/windows/win32/api/d3d11/nf-d3d11-id3d11videodevice-checkvideodecoderformat) · [NVDEC hardware matrix](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvdec-application-note/index.html) |
| Linux | VA-API, Vulkan Video AV1 or NVDEC, depending on the driver and device. | Query the actual decode profile, depth, chroma and surface formats. Vulkan Video exposes AV1 elementary-stream decoding, and surface sharing or a GPU conversion pass depends on the active renderer. [VA-API profiles](https://github.com/intel/libva/blob/master/va/va.h) · [Vulkan Video AV1](https://docs.vulkan.org/refpages/latest/refpages/source/VK_KHR_video_decode_av1.html) |

FFmpeg's native AV1 backend has real hardware integrations for VideoToolbox, D3D11/12, VA-API, NVDEC and Vulkan. It is a candidate for a multi-platform prototype. libheif lists dav1d, libaom and FFmpeg for AVIF. Switching the container reader while retaining dav1d still uses the same AV1 reconstruction code. CrabbyAvif is the most directly relevant platform-specific alternative for Android. I found no measured reason to add one of these dependencies to this extension for the existing game corpus. [FFmpeg AV1 hardware backends](https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/av1dec.c) · [libheif codec table](https://github.com/strukturag/libheif#supported-features) · [CrabbyAvif](https://github.com/webmproject/CrabbyAvif)

For a project with large opaque 4:2:0 textures, I would prototype the texture API on an AV1-capable device. Measure first image with a new session, repeat with a reusable session, and stop the timer when the Defold texture is GPU-ready. Record process RSS, decoded-surface pool size and GPU memory, and validate rendered pixels. Neither of the two identified desktop test machines provides a hardware AV1 result. The measurements here establish the software baseline for that comparison.

## Reproduce the macOS measurements

The runs used Apple Clang 21.0.0 on an M1 Max, macOS 27.0.1. Each fixture and backend ran in five fresh processes, with shuffled launch order. Each process loaded the input once, ran one first decode, then 21 warm decodes. Each call created a decoder, decoded single-threaded, allocated fresh output, performed conversion and destroyed the decoder before returning. Reported warm times are medians of the five process medians. RSS is the median of five process high-water marks from `getrusage`, including the output and allocator-retained pages. File I/O, output verification, Lua scheduling, GPU uploads, and memory in other processes are outside these numbers. The 10-bit conversion series repeated the same procedure with the three color conversion variants. [Benchmark source](native_backends.cpp) · [Raw results](native_backends_results.csv)

Place the unpacked sources in a working directory as `libavif`, `dav1d`, `libgav1` and `aom`. Use the tags below. The helper extracts the original arm64 archives and decoder from Git commit `16fe41a` and links the current checkout as `dav1d-current`. It requires Xcode, CMake, Ninja, Meson and patch. The full-libyuv control uses the pinned build in the earlier conversion benchmark. [libavif v1.4.2](https://github.com/AOMediaCodec/libavif/tree/v1.4.2) · [dav1d 1.5.4](https://github.com/videolan/dav1d/tree/1.5.4) · [libgav1 v0.20.0](https://chromium.googlesource.com/codecs/libgav1/+/refs/tags/v0.20.0) · [libaom v3.14.1](https://aomedia.googlesource.com/aom/+/refs/tags/v3.14.1) · [Full libyuv build](native.md#reproduce-on-an-apple-silicon-mac)

```sh
out=$(mktemp -d)
sh benchmark/build_native_backends.sh "$sources" "$out"
for backend in dav1d gav1 aom dav1d-masked dav1d-trimmed dav1d-10bit dav1d-current; do
    "$out/$backend" example/assets/ridgeline.avif 21 "$out/$backend.rgba" || exit 1
done
shasum -a 256 "$out"/*.rgba
```

The upstream fixture paths are `tests/data/io/kodim23_yuv420_8bpc.avif`, `tests/data/io/cosmos1650_yuv444_10bpc_p3pq.avif` and `tests/data/seine_hdr_rec2020.avif` in libavif v1.4.2. The two enlarged stills are synthetic variants used to exercise larger texture sizes. FFmpeg 8.0 generated them with the following commands.

```sh
ffmpeg -i "$sources/libavif/tests/data/io/kodim23_yuv420_8bpc.avif" -vf scale=1920:1280 \
    -frames:v 1 -pix_fmt yuv420p -c:v libaom-av1 -still-picture 1 -cpu-used 8 -crf 38 -threads 1 "$out/large420.avif"
ffmpeg -i "$sources/libavif/tests/data/seine_hdr_rec2020.avif" -vf scale=1280:960 \
    -frames:v 1 -pix_fmt yuv420p10le -c:v libaom-av1 -still-picture 1 -cpu-used 8 -crf 32 -threads 1 "$out/seine420.avif"
"$out/dav1d" "$out/seine420.avif" 21
"$out/dav1d-10bit" "$out/seine420.avif" 21
"$out/dav1d-current" "$out/seine420.avif" 21
```
