# Chrome memory while creating Defold textures

The tables archive the original packaging experiment, including its linked-WASM comparison engine. The current sampler below measures the shipping paths.

On an M1 Max, a single 768 × 576 AVIF sprite raised Chrome renderer RSS by **14.4 MiB** with the browser decoder, **18.9 MiB** with the downloadable fallback and **13.2 MiB** with a decoder linked into the game. Defold's PNG and opaque JPEG paths used **11.8 MiB** and **10.1 MiB** above their own baselines during that first decode.

With eleven serial replacements, the browser decoder was still the fastest AVIF decoder in the separate timing test, and it had the largest renderer RSS increase here, **34.5 MiB**. Two seconds after the final texture was released, browser AVIF was **33.3 MiB** above baseline. A forced JavaScript garbage collection brought that down to **14.5 MiB**. The observed one-image and burst peaks describe different workloads. [Decode times and callback latency](web_compare.md)

All figures are MiB. Baseline and peak columns show absolute process RSS. Each Δ is taken against the same launch’s baseline, then the table reports the median of those paired differences. Brackets give the range across launches. Burst and no-op rows each cover five launches. Single-image rows each cover three. A texture resource uses `resource.create_texture` with the AVIF result or Defold’s `image.load_buffer`. The GUI path uses `avif.new_gui_texture` or `image.load` followed by `gui.new_texture`.

## Texture resource renderer RSS

| Decoder | Baseline | Burst peak | Burst peak Δ [range] | Holding texture Δ | Released, 2 s idle Δ | After V8 GC Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 152.3 | 186.8 | +34.5 [34.3–35.1] | +32.6 | +33.3 | +14.5 |
| AVIF, downloaded WASM | 151.5 | 172.0 | +20.8 [20.1–20.9] | +20.8 | +21.9 | +17.0 |
| AVIF, linked WASM | 151.2 | 167.7 | +16.7 [14.4–17.0] | +16.8 | +17.2 | +17.1 |
| PNG, Defold image | 148.2 | 165.2 | +16.9 [16.8–17.1] | +17.1 | +18.4 | +18.2 |
| JPEG, Defold image | 149.2 | 164.8 | +15.8 [14.5–16.4] | +16.4 | +17.0 | +16.9 |

## GUI texture renderer RSS

| Decoder | Baseline | Burst peak | Burst peak Δ [range] | Holding texture Δ | Released, 2 s idle Δ | After V8 GC Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 150.3 | 185.7 | +34.6 [26.1–36.0] | +32.6 | +33.6 | +14.8 |
| AVIF, downloaded WASM | 150.4 | 171.1 | +20.8 [20.6–20.9] | +20.9 | +22.4 | +17.4 |
| AVIF, linked WASM | 151.8 | 167.5 | +15.4 [15.0–15.7] | +15.4 | +17.9 | +17.7 |
| PNG, Defold image | 148.1 | 164.8 | +16.7 [16.1–16.8] | +16.8 | +18.3 | +18.1 |
| JPEG, Defold image | 149.1 | 163.5 | +15.1 [14.4–15.2] | +15.2 | +16.9 | +16.8 |

## One texture resource

| Decoder | Renderer baseline | Peak | Peak RSS Δ [range] | Released, 2 s idle Δ | After V8 GC Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 151.5 | 165.8 | +14.4 [14.4–14.6] | +15.9 | +14.3 |
| AVIF, downloaded WASM | 151.4 | 170.3 | +18.9 [18.4–18.9] | +21.5 | +16.8 |
| AVIF, linked WASM | 151.8 | 165.7 | +13.2 [13.1–13.9] | +17.0 | +17.2 |
| PNG, Defold image | 149.0 | 161.0 | +11.8 [11.0–12.2] | +18.2 | +18.3 |
| JPEG, Defold image | 148.3 | 158.2 | +10.1 [9.3–10.4] | +17.8 | +18.0 |

## Chrome GPU process and renderer physical footprint

| Sprite or control | GPU RSS baseline | GPU peak RSS Δ | GPU idle RSS Δ | Renderer footprint baseline | Renderer peak footprint Δ | Renderer idle footprint Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 98.6 | +5.2 | -2.7 | 40.0 | +32.2 | +25.4 |
| AVIF, downloaded WASM | 98.9 | +5.2 | -2.2 | 39.8 | +18.3 | +13.7 |
| AVIF, linked WASM | 98.7 | +5.2 | -2.1 | 42.1 | +17.5 | +9.2 |
| PNG, Defold image | 98.2 | +5.1 | -2.8 | 39.4 | +18.1 | +6.8 |
| JPEG, Defold image | 98.6 | +3.0 | -3.3 | 39.9 | +17.1 | +6.3 |
| Stock no-op | 98.5 | +0.1 | -4.4 | 39.4 | +0.6 | +1.8 |
| Default no-op | 98.2 | +0.1 | -4.5 | 39.3 | +0.6 | +1.7 |
| Linked no-op | 100.7 | +0.1 | -4.5 | 42.2 | +0.5 | +0.7 |

## Renderer RSS drift without decoding

| Engine | Baseline | No-op peak Δ [range] | At two seconds Δ | After V8 GC Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock no-op | 148.4 | +2.6 [2.0–2.7] | +4.4 | +4.6 |
| Default no-op | 150.4 | +2.6 [1.8–2.6] | +4.2 | +4.4 |
| Linked no-op | 151.5 | +2.5 [1.9–2.5] | +7.0 | +7.2 |

## WASM capacity and idle behavior

The main engine’s actual linear-memory capacity was 256 MiB at every observation. The downloadable decoder’s separate linear memory grew to 5.5 MiB. In all 13 fallback launches a weak reference could still reach that memory at the two-second idle observation, and it was gone after the forced V8 collection. The extension drops its own reference to the instance after one idle second and retains the compiled module. Chrome chooses when it collects unreachable objects. The measured physical footprint and RSS can stay elevated for other reasons, including engine allocations, allocator reuse and normal Chrome activity. [Fallback allocation and release](../extension-avif/lib/web/library_avif.js)

## Measurement conditions

- Apple M1 Max, macOS 27.0.1, Google Chrome 158.0.8127.89 headless, Defold 1.14.1 single-threaded release, December 2, 2026. A fresh Chrome process loaded one game tab per trial. Each case used its normal release engine. Browser AVIF and the downloadable decoder used the default extension. The linked codec ran in the larger linked engine. PNG and JPEG ran in an engine without extensions. The three measured engines were all locally relinked from the same release SDK. Their main WASM files were 3,026,948 bytes without extensions, 3,030,527 bytes with the default extension and 3,552,963 bytes with the linked decoder. [Engine sizes and delivery cost](README.md)
- The 768 × 576 compressed input stayed in memory from baseline through release. Each burst decoded the same artwork eleven times. Before replacing the preceding texture, the scene released it and collected Lua garbage. At the end it kept the last texture through the **holding** phase, dropped the decoded CPU buffer, then released the texture and collected Lua garbage again. The **idle** phase started two seconds later. The final column adds a forced V8 collection and a 150 ms settling period. Each plateau reports a 250 ms sample window.
- Baseline is the resident size after reading the image, startup, a Lua collection, a V8 collection and a short settling period. Peak is the highest process sample from advancing the baseline gate through the last decode and cleanup callback. Allocations can rise or fall later, including on idle frames. RSS counts resident pages and includes shared pages. Physical footprint is the separate macOS measure of physical memory charged to that process. The GPU figures measure the GPU process on the host. GPU device allocations and the entire browser process tree are outside these figures.
- The runner identified the page’s renderer by tracing a unique performance mark and checked the OS PID against Chrome’s process registry. It also checked the isolated browser’s GPU PID. Tracing stopped before sampling. A separate process read the two PIDs’ RSS and physical footprint via `proc_pid_rusage`, including during synchronous decoding on the renderer thread. The median observed sampling interval during a burst or single decode was 1.52 ms across trials. One sidecar GUI trial had a 46.7 ms scheduling gap. Short-lived allocations may occur between OS samples.
- The game checked dimensions, orientation, five color and alpha samples, backend selection, and successful texture creation. PNG and AVIF decoded to premultiplied RGBA8. The JPEG flattened the background and decoded to RGB8. Every software fallback run fetched the decoder once. All other runs made zero fallback requests. [Benchmark scene](compare/run.lua) · [OS sampler](web_memory_sample.py) · [Raw repeated-trial data](web_memory_results.json) · [Additional single-image trials](web_memory_single.json)

## Run the current sampler

The runner requires macOS, Google Chrome, Node.js, Playwright and Python 3. Use a release bundle built from the project root with `benchmark/compare/compare.project`. The built-in image, browser AVIF, downloadable AVIF and idle control cases can all run in one bundle. For each fallback trial the runner simulates a failed HTML capability probe, so prefetch and compilation can begin before the pre-decode baseline.

```sh
java -jar "$BOB_JAR" --platform wasm-web --architectures wasm-web --variant release \
  --archive --settings benchmark/compare/compare.project --bundle-output /tmp/avif-image-web build bundle
node benchmark/web_memory.cjs --default /tmp/avif-image-web/ExtensionAVIF \
  --rounds 5 --single 3 --output /tmp/avif-web-memory.json
```

Pass `--stock DIRECTORY` to supply a matching extension-free bundle of the same benchmark scene. The runner then uses it for the PNG/JPEG and stock control cases. `PLAYWRIGHT_MODULE` may point to a local Playwright installation. The command records five fresh processes for each burst and idle control, plus three fresh processes for each single-image sprite test. All sampled RSS, physical footprint and linear-memory capacities are in bytes in the JSON.
