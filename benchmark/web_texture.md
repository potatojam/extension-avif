# Web texture loading in Defold

On this 768 × 576 AVIF, direct browser upload reduced warm decode, allocation and upload work by **13% for GUI**, **11% for a fresh sprite texture** and **16% for repeated updates of one sprite texture**. Both APIs delivered the texture to Lua in about **33 ms** on the steady 60 Hz update loop. A separate GPU-completion measurement also landed at about 33 ms. With the downloadable decoder, the direct texture route took 1.0–1.3 ms more work across the three workloads.

## Latency

Times are milliseconds. Each case had five fresh Chrome contexts. Each context supplied one first use and ten warm samples. The GPU-completion column comes from a second set of five contexts per AVIF case. Individual columns show independent medians, except for the indicated 95th percentile.

| Target | Decoder and API | Warm work | First callback | Warm callback | Warm callback p95 | Warm GPU complete |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| GUI | Browser, pixel buffer | 8.54 | 24.73 | 33.03 | 33.71 | 32.96 |
| GUI | Browser, direct texture | 7.44 | 26.18 | 33.02 | 33.77 | 32.94 |
| GUI | Downloaded WASM, pixel buffer | 17.45 | 38.52 | 32.99 | 34.93 | 32.95 |
| GUI | Downloaded WASM, direct texture | 18.72 | 39.71 | 32.97 | 33.78 | 32.81 |
| GUI | PNG, `image.load` | 5.36 | 9.64 | 5.39 | 6.60 | — |
| GUI | Opaque JPEG, `image.load` | 6.25 | 9.44 | 6.28 | 6.81 | — |
| Sprite resource | Browser, pixel buffer | 8.33 | 22.71 | 33.02 | 33.48 | 33.13 |
| Sprite resource | Browser, direct texture | 7.40 | 18.88 | 33.02 | 33.68 | 32.88 |
| Sprite resource | Downloaded WASM, pixel buffer | 17.45 | 39.26 | 33.01 | 33.92 | 32.62 |
| Sprite resource | Downloaded WASM, direct texture | 18.61 | 39.72 | 33.04 | 34.19 | 32.88 |
| Sprite resource | PNG, `image.load_buffer` | 5.33 | 9.48 | 5.35 | 6.62 | — |
| Sprite resource | Opaque JPEG, `image.load_buffer` | 6.30 | 9.77 | 6.33 | 6.61 | — |
| Reused sprite resource | Browser, pixel buffer | 8.41 | 25.20 | 33.09 | 33.73 | 32.97 |
| Reused sprite resource | Browser, direct texture | 7.08 | 16.39 | 32.98 | 33.89 | 33.08 |
| Reused sprite resource | Downloaded WASM, pixel buffer | 17.41 | 39.80 | 33.05 | 33.77 | 32.78 |
| Reused sprite resource | Downloaded WASM, direct texture | 18.42 | 39.52 | 33.04 | 34.33 | 32.80 |

On the fresh browser resource path, time to decoded pixels was 8.16 ms with the buffer API. A browser bitmap was ready in 5.62 ms with the texture API. Submitting the texture upload took 0.11 ms and 1.51 ms respectively. The GPU readback in the separate completion test ensures that both paths had finished the upload. The PNG occupied 96,167 encoded bytes and the opaque JPEG occupied 61,056. [Ordinary timing, transfer counts and GPU hashes](web_texture_timing.json) · [GPU completion timing](web_texture_gpu.json)

Separate verification runs read all 1,769,472 RGBA bytes back from the actual Defold texture. Each fresh direct browser load issued one image-sized `ImageBitmap` upload and zero image-sized typed-buffer uploads. The full GPU image matched the browser pixel API byte-for-byte on both GUI and sprite targets. The downloadable WASM also matched its own pixel API. On a preallocated resource, two consecutive updates through each API used the same WebGL texture object. The CPU path additionally checked independent color samples, including the translucent edge and top/bottom orientation. [WebGL verification probe](web_texture_probe.cjs)

## Memory

Direct browser upload reduced the median increase in renderer RSS from **33.0 to 8.8 MiB** during eleven sprite loads and from **14.3 to 6.2 MiB** for one sprite. GPU process RSS rose by 5.2 MiB during the burst with either AVIF API. With the downloadable decoder, the two burst peak ranges overlap. The direct sprite path’s median peak was 1.5 MiB lower.

All figures are MiB. A fresh Chrome process loaded one tab per trial. Each burst and no-decode control ran five times. Each single-sprite case ran three times. Deltas are paired within a process before taking the median. Brackets show the range of peak deltas.

| Workload | API | Renderer baseline RSS | Renderer peak RSS Δ [range] | Renderer peak footprint Δ | Released, 2 s idle RSS Δ | After V8 GC RSS Δ | GPU process peak RSS Δ |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sprite burst | Browser, pixel buffer | 151.2 | 33.0 [18.0–36.1] | 26.4 | 32.3 | 13.5 | 5.2 |
| Sprite burst | Browser, direct texture | 151.5 | 8.8 [7.8–9.8] | 6.5 | 8.2 | 8.0 | 5.2 |
| Sprite burst | Downloaded WASM, pixel buffer | 153.2 | 28.1 [26.7–32.5] | 27.5 | 29.8 | 24.9 | 5.2 |
| Sprite burst | Downloaded WASM, direct texture | 152.6 | 26.6 [25.7–30.4] | 23.9 | 28.1 | 23.1 | 5.2 |
| Sprite burst | PNG, `image.load_buffer` | 150.7 | 16.8 [16.8–16.9] | 18.0 | 18.4 | 18.3 | 5.1 |
| Sprite burst | Opaque JPEG, `image.load_buffer` | 151.3 | 16.3 [16.2–16.8] | 17.2 | 17.7 | 17.6 | 3.0 |
| GUI burst | Browser, pixel buffer | 151.6 | 35.3 [34.4–35.7] | 27.8 | 33.6 | 14.7 | 5.2 |
| GUI burst | Browser, direct texture | 150.3 | 9.8 [8.5–10.2] | 8.2 | 5.8 | 5.6 | 5.2 |
| GUI burst | Downloaded WASM, pixel buffer | 152.6 | 28.2 [27.4–32.5] | 26.3 | 29.7 | 24.8 | 5.2 |
| GUI burst | Downloaded WASM, direct texture | 152.3 | 25.2 [22.5–29.4] | 23.9 | 25.2 | 15.4 | 5.2 |
| GUI burst | PNG, `image.load` | 151.2 | 16.5 [-0.6–16.6] | 17.4 | -8.4 | -15.6 | 5.1 |
| GUI burst | Opaque JPEG, `image.load` | 151.5 | 14.1 [7.1–14.9] | 15.8 | 15.9 | 15.7 | 3.0 |
| One sprite | Browser, pixel buffer | 152.3 | 14.3 [14.3–15.3] | 7.2 | 15.6 | 13.8 | 3.5 |
| One sprite | Browser, direct texture | 150.8 | 6.2 [6.2–7.1] | 6.2 | 7.3 | 7.1 | 3.4 |
| One sprite | Downloaded WASM, pixel buffer | 153.0 | 21.5 [20.0–21.9] | 21.8 | 25.7 | 21.0 | 2.4 |
| One sprite | Downloaded WASM, direct texture | 152.6 | 18.1 [17.7–19.0] | 19.5 | 23.9 | 19.3 | 3.5 |
| One sprite | PNG, `image.load_buffer` | 151.9 | 9.7 [9.3–10.6] | 14.1 | 17.9 | 13.6 | 3.4 |
| One sprite | Opaque JPEG, `image.load_buffer` | 151.6 | 9.8 [8.9–10.7] | 13.5 | 16.9 | 16.7 | 3.0 |
| No decode | Idle control | 150.6 | 2.5 [-1.0–2.6] | 0.5 | 3.6 | 3.6 | 0.1 |

The OS sampler recorded RSS and physical footprint for the renderer and GPU process. Its median sampling interval during the decode phase was 1.28 ms across trials. The largest scheduling gap was 27.74 ms, so shorter peaks can be missed. A negative RSS delta means fewer pages were resident during that phase than during the measured baseline. All engine WASM memories had 256 MiB of linear address space. The downloadable decoder had a separate 5.5 MiB linear memory while holding the image. After idle eviction and forced V8 collection, no live sidecar memory remained in any trial. [RSS, physical footprint and WASM capacity](web_texture_memory.json)

## What the tests measure

The shared scene loads the 20,492-byte, 768 × 576 AVIF into memory before starting each timer. Each GUI sample creates a fresh named dynamic texture. Each fresh AVIF resource sample creates a 1 × 1 RGBA8 texture, then updates it to the decoded dimensions. Both APIs include the cost of the same initial allocation. The scene keeps each fresh texture until the next sample, releases it and collects Lua garbage before starting the next timer. The reused-resource cases preallocate one 768 × 576 RGBA8 texture before timing, keep it alive across samples and update it via `resource.set_texture` or `avif.load_texture`. The PNG and opaque JPEG comparisons use Defold's synchronous `image.load` for GUI and `image.load_buffer` for resources, each with its usual fresh texture creation call.

- **Work** adds target setup, the extension's dispatch-to-decode-ready duration and the upload call. This elapsed time includes scheduling by the browser.
- **Callback** measures elapsed time from Lua submission through texture upload and delivery to Lua. The engine's frame loop affects asynchronous callback latency. For built-in image APIs this column measures synchronous time until texture creation returns.
- **GPU complete** uses a separate instrumented session. It attaches the uploaded texture to a framebuffer and synchronously reads one texel after the upload, including the readback overhead. The ordinary timing and RSS runs use unmodified WebGL functions. The benchmark measures texture availability, with no presentation or HTTP-image transfer in these timers.
- **Renderer peak Δ** is the peak RSS during an eleven-decode burst minus that launch’s baseline. Baseline includes the running engine and compressed fixture. The OS samples Chrome's tab renderer and GPU processes independently. The final texture stays live during the holding phase. The scene then releases it, collects Lua garbage and idles for two seconds. A separate final phase forces a V8 collection. GPU process RSS includes driver allocations and shared mappings. Device VRAM is outside the measurement.

The host was an Apple M1 Max running macOS 27.0.1 and Chrome 158.0.8127.89 headless with ANGLE Metal. The browser route, downloadable WASM and built-in image APIs ran in the same single-thread Defold 1.14.1 release engine. The fallback runs emulated an unsupported AVIF browser from the first HTML probe. Each fallback context requested the then-current 515,949-byte decoder once. All browser and built-in image contexts made zero decoder requests. The server served uncompressed WASM over loopback. Browser transfer, initialization and frame scheduling on other machines can change first-use times. [Subsequent fallback size and timing measurements](size.md#downloadable-decoder)

## Reproduce

Use the release bundle with the shared comparison scene, Chrome and Playwright. The RSS sampler also requires macOS and Python 3. `PLAYWRIGHT_MODULE` can point to an existing Playwright installation.

```sh
java -jar "$BOB_JAR" --platform wasm-web --architectures wasm-web --variant release \
  --archive --settings benchmark/compare/compare.project --bundle-output /tmp/avif-texture-web build bundle
bundle=/tmp/avif-texture-web/ExtensionAVIF
node benchmark/web_compare.cjs --bundle "$bundle" --texture-apis --rounds 5 --warm 10 --output /tmp/texture-latency.json
node benchmark/web_compare.cjs --bundle "$bundle" --texture-apis --sync-gpu --rounds 5 --warm 10 --output /tmp/texture-gpu.json
node benchmark/web_memory.cjs --default "$bundle" --texture-apis --rounds 5 --single 3 --output /tmp/texture-memory.json
```
