# Memory and RSS

The 768 × 576 AVIF and PNG each produce **1.6875 MiB** of premultiplied RGBA pixels. The opaque JPEG produces **1.265625 MiB** of RGB. Those are CPU pixel payloads. Encoder settings and download size do not determine their size. A 3840 × 2160 RGBA image, for example, needs 31.64 MiB per full-size pixel buffer before decoder scratch space or texture upload.

## macOS

The Defold 1.14.1 Metal test ran on an M1 Max. Each row is a median of three fresh engine processes. Each process loaded its compressed image, established a baseline, created 20 textures in sequence, then released the last texture and ran Lua garbage collection. All sizes below are MiB. Both growth columns use the baseline from the same process, and the idle reading is taken about two seconds after release.

| Format and texture | Baseline RSS | Sampled peak RSS | Peak RSS growth | Idle RSS growth | Peak physical footprint growth |
| --- | ---: | ---: | ---: | ---: | ---: |
| AVIF, GUI | 92.6 | 103.4 | 10.8 | 7.9 | 13.9 |
| PNG, GUI | 93.2 | 104.9 | 11.6 | 6.7 | 15.1 |
| JPEG, GUI | 92.8 | 101.6 | 8.2 | 3.5 | 11.6 |
| AVIF, sprite | 93.0 | 103.3 | 10.3 | 7.2 | 11.7 |
| PNG, sprite | 93.0 | 104.4 | 11.4 | 8.0 | 13.5 |
| JPEG, sprite | 92.9 | 102.8 | 9.8 | 8.0 | 13.2 |

For a **single sprite texture**, peak RSS grew by **6.48 MiB** for AVIF, **4.98 MiB** for PNG and **6.69 MiB** for JPEG. Two seconds after release, growth was **4.88 MiB**, **3.25 MiB** and **5.00 MiB** respectively. Including the extension without decoding gave a baseline of 92.6 MiB RSS, compared with 92.9 MiB in the stock engine. The run ranges overlapped. AVIF and PNG also had overlapping ranges for peak sprite RSS growth over 20 replacements. In a separate CPU-only test, the shipped AVIF decoder and Apple ImageIO respectively peaked at 14.66 MiB and 30.44 MiB across 32 decodes from a 5.66 MiB baseline. [macOS measurements and reproduction](mac_memory.md) · [Standalone decoder comparison](apple_imageio.md)

## Chrome

The same M1 Max ran Chrome 158. Each row is a median of five fresh browser launches with 11 serial sprite texture creations. These measurements preceded the fallback size and startup changes. Browser AVIF and the separate WASM used the default extension bundle. The linked AVIF row used the experimental engine that informed the decision to ship a downloadable decoder. PNG/JPEG used the stock engine. The sampler identified the game tab's renderer by OS process ID and sampled the GPU process separately. All columns are MiB. Growth uses the same process's pre-decode baseline.

| Sprite path | Renderer baseline RSS | Renderer peak RSS during burst | Peak RSS growth | Idle RSS growth after release | Idle RSS growth after forced V8 GC | GPU-process peak RSS growth |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 152.3 | 186.8 | 34.5 | 33.3 | 14.5 | 5.2 |
| AVIF, downloadable WASM | 151.5 | 172.0 | 20.8 | 21.9 | 17.0 | 5.2 |
| AVIF, linked WASM | 151.2 | 167.7 | 16.7 | 17.2 | 17.1 | 5.2 |
| PNG, Defold image | 148.2 | 165.2 | 16.9 | 18.4 | 18.2 | 5.1 |
| JPEG, Defold image | 149.2 | 164.8 | 15.8 | 17.0 | 16.9 | 3.0 |

The browser AVIF path decoded fastest and had the largest burst increase in renderer RSS. After V8 collection it had the smallest renderer increase of the five paths. The no-decode controls also grew by 2.5–2.6 MiB over the equivalent decode window. The two idle readings are taken after that window, so they can exceed its sampled peak. Idle RSS includes runtime caches, allocator pages and ordinary browser activity. The GPU process has separate accounting and can share pages with the renderer. These numbers measure one tab's workload on one browser and machine. [Chrome measurements and reproduction](web_memory.md) · [Decode times](web_compare.md)

For **one sprite texture** in a fresh renderer, peak RSS growth was **14.4 MiB** for browser AVIF, **18.9 MiB** for downloadable WASM and **13.2 MiB** for linked WASM. Defold's PNG and JPEG paths grew by **11.8 MiB** and **10.1 MiB**. Each value is the median of three fresh launches. The browser decoder shows the largest difference between a single image and a burst.

## What each decode holds

| Path | CPU memory used to deliver pixels to Defold |
| --- | --- |
| Native or linked AVIF | Borrows the compressed Lua string and writes this image directly into one Defold RGBA buffer. The decoder also needs AV1 working memory. Quarter turns and some crop offsets require another temporary RGBA allocation. |
| Browser AVIF | Uses a Blob, a decoded browser image, a canvas and canvas readback, then copies the pixels into the Defold buffer. It closes the bitmap and clears the canvas after the transfer. Browser allocation and reclamation depend on the implementation. |
| Downloadable AVIF WASM | Copies the compressed input into its own WASM heap. At the final copy, the sidecar and Defold briefly hold an RGBA output each, totaling **3.375 MiB** in pixel payloads for this image. The sidecar output is part of the sidecar heap. |
| Defold image with PNG or JPEG | Defold 1.14.1 decodes to an intermediate image, copies the pixels into the Lua string returned by `image.load` or the Defold buffer returned by `image.load_buffer`, then frees the intermediate image. |

The native queue runs one decode at a time. A game can still hold several completed buffers or textures. The example releases the previous GUI texture after uploading its replacement, so both textures can briefly be live. [Native allocation and ownership](../extension-avif/src/extension.cpp) · [Native conversion and scratch space](../extension-avif/src/decode.cpp) · [Browser and sidecar transfers](../extension-avif/lib/web/library_avif.js) · [Defold 1.14.1 image implementation](https://github.com/defold/defold/blob/1.14.1/engine/gamesys/src/gamesys/scripts/script_image.cpp)

The sidecar starts with **2 MiB** of linear memory and grows to **5.5 MiB** on the example. It frees its input and output after each decode, reuses the instance during a burst, then drops its reference to the instance after one idle second. The compiled module stays cached. At the final forced collection the sidecar memory object was gone in every fallback trial. The main engine's WASM capacity stayed at **256 MiB** at every checkpoint for every path. These capacities describe addressable WASM memory. RSS measures pages resident in a particular OS process and changes when the runtime or OS reclaims pages. [Sidecar heap measurements](README.md) · [Apple's resident size and footprint measurements](https://developer.apple.com/documentation/xcode/analyzing-the-memory-usage-of-your-metal-app)
