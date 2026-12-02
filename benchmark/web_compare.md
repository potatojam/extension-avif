# Web texture benchmark against Defold image

The tables archive the original packaging experiment, including its linked-WASM comparison engine. The current benchmark below covers the shipping browser and downloadable-WASM paths and Defold's image APIs.

On this 768 × 576 illustration, PNG had the lowest warm decode time in Chrome. For a sprite texture, Defold's `image.load_buffer` took 5.11 ms with PNG and 6.09 ms with JPEG. The browser decoded AVIF in 8.05 ms. The two software AVIF paths took about 17 ms. The AVIF image occupied 20,492 bytes, compared with 96,167 bytes for the PNG. The 61,056-byte JPEG uses an opaque background.

Each table reports milliseconds. **Decode** measures time to decoded pixels. **Lua ready** includes extension dispatch and callback scheduling. **Upload call** measures elapsed time inside the CPU-side texture creation call. **Total** measures submission through the return of that call. GPU completion and presentation occur outside these timers. Columns show independent medians.

## GUI textures

| Decoder | First decode | First total | Warm decode | Warm Lua ready | Warm upload call | Warm total | Warm total p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 17.07 | 25.84 | 7.82 | 32.83 | 0.14 | 32.99 | 34.43 |
| AVIF, downloaded WASM | 35.49 | 41.47 | 17.20 | 32.85 | 0.15 | 33.02 | 33.72 |
| AVIF, linked WASM | 29.57 | 34.58 | 16.73 | 17.13 | 0.12 | 17.28 | 18.45 |
| PNG, `image.load` | 8.38 | 9.37 | 4.98 | 4.98 | 0.14 | 5.17 | 6.36 |
| JPEG, `image.load` | 8.15 | 9.07 | 6.04 | 6.04 | 0.12 | 6.17 | 6.38 |

## Game-object texture resources

| Decoder | First decode | First total | Warm decode | Warm Lua ready | Warm upload call | Warm total | Warm total p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF, browser | 16.11 | 22.91 | 8.05 | 32.90 | 0.15 | 33.10 | 33.31 |
| AVIF, downloaded WASM | 35.76 | 41.19 | 17.14 | 32.83 | 0.15 | 33.01 | 33.95 |
| AVIF, linked WASM | 29.73 | 35.01 | 16.90 | 17.25 | 0.14 | 17.41 | 18.71 |
| PNG, `image.load_buffer` | 8.20 | 9.11 | 5.11 | 5.11 | 0.14 | 5.31 | 6.52 |
| JPEG, `image.load_buffer` | 8.30 | 9.20 | 6.09 | 6.09 | 0.14 | 6.24 | 6.47 |

GUI tests call `avif.new_gui_texture` with the AVIF result or `gui.new_texture` with the string returned by `image.load`. Game-object tests call `resource.create_texture` with the buffer returned by the selected decoder. The PNG and AVIF use premultiplied RGBA8. JPEG produces RGB8 and therefore uploads three bytes per pixel. All outputs use the same bottom-up orientation.

Defold delivers AVIF results to Lua during its update loop. The browser produced the sprite pixels in 8.05 ms and the complete call-to-texture path took 33.10 ms. The linked codec ran synchronously on the engine thread and returned the texture in 17.41 ms. Defold's built-in image APIs also run synchronously. Callback latency and synchronous engine-thread time have different effects on game responsiveness.

## Measurement conditions

- Apple M1 Max, macOS 27.0.1, Chrome 158.0.8127.89 headless with ANGLE's Apple Metal renderer, Defold 1.14.1 single-threaded release, December 2, 2026.
- Ten codec and texture-API combinations ran in one identically linked engine. Five fresh browser contexts per combination produced five first samples and 50 warm samples. Case order rotated between rounds. Each context decoded once per available frame, with cleanup and Lua collection outside its timers.
- Compressed artwork was in memory before timing. The first sidecar decode fetched the 530,139-byte uncompressed WASM once per context from loopback, then compiled and instantiated it. Median fetch duration was 1.74 ms. Browser AVIF, linked AVIF and both built-in image APIs made zero sidecar requests. See the separate test for simulated network startup costs. [Web delivery benchmark](README.md)
- Every run checked dimensions and sampled the sun, transparent corner, landscape, and antialiased edge outside the timed interval. The sampled results matched across GUI and resource paths. Values for both software AVIF paths matched exactly at the sampled positions. The shared scene contains the RGB and alpha tolerances. [Shared benchmark scene](compare/run.lua) · [Raw samples](web_compare_results.json)

## Run the current benchmark

Build the scene from the project root. The runner compares eight combinations of decoder and texture API. It simulates an unsupported browser for the downloadable fallback so the HTML probe can start the download during engine startup. The runner needs Node.js, Playwright and Google Chrome. `PLAYWRIGHT_MODULE` may point to a local Playwright installation.

```sh
java -jar "$BOB_JAR" --platform wasm-web --architectures wasm-web --variant release \
  --archive --settings benchmark/compare/compare.project --bundle-output /tmp/avif-image-web build bundle
node benchmark/web_compare.cjs --bundle /tmp/avif-image-web/ExtensionAVIF \
  --output /tmp/avif-image-web-results.json
```
