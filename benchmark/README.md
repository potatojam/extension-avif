# Web AVIF decoding benchmark

The current extension uses the browser decoder and a downloadable WASM fallback. The probe in the merged HTML template checks AVIF support during engine startup. An unsupported browser starts fetching and compiling the fallback at that point. A browser that passes the probe loads the fallback only if it later rejects a particular file.

## Shipping bundle

The release contains `avif.decode()` for CPU pixels and `avif.load_texture()` for direct WebGL upload. The texture measurements include first use, repeated updates, GPU completion, renderer RSS and Defold's PNG/JPEG controls. [Texture performance and memory](web_texture.md)

| Asset or size change | Raw bytes | gzip 9 bytes | Brotli 11 bytes |
| --- | ---: | ---: | ---: |
| Separate fallback WASM | 483,455 | 206,840 | 170,406 |
| Main engine WASM and engine JS increase over stock | 15,693 | 5,794 | 4,419 |
| Startup increase including merged HTML and loader | 18,302 | 6,867 | 5,297 |

The stock engine was relinked with the same SDK and flags. Compressed sizes use separate compression for each file and exclude game assets. The two engine rows come from the direct texture upload release. The fallback row describes the current decoder. [Engine comparison and historical bundle hashes](texture_bundle_sizes.json) · [Current fallback size and three-browser comparison](size.md#downloadable-decoder)

## Pixel API startup measurements

On the M1 Max, Chrome 158 decoded the 768 × 576 AVIF to a Defold pixel buffer in **8.01 ms** warm using the browser and **17.49 ms** using the downloadable decoder. Both cases used automatic routing in the pixel-only Defold 1.14.1 release, before the addition of direct texture upload. Five fresh contexts per case each decoded one first-use sample and ten warm samples. Every alpha value matched across the two paths. The largest RGB difference was one level out of 255. A supported browser made zero decoder requests. Both a rejected probe and a rejection of a subsequent image after a successful probe fetched the fallback once across three decodes.

| Automatic route | Navigation to first Lua result | Fallback requests |
| --- | ---: | ---: |
| Native browser AVIF | 1.315 s | 0 |
| Failed probe, downloadable decoder | 1.488 s | 1 |

The network measurements used an empty cache, 10 Mbit/s throughput, 40 ms latency and gzip delivery of JS and WASM. Each row is a median of three launches. In all three failed-probe trials, the fallback download ran during the engine download. At the median, the fallback request began **11.0 ms** after the main engine WASM request. It finished **591 ms** after navigation, while the main engine WASM finished at **1,403 ms**. [Shipping measurements, artifact hashes and resource timing](shipping_web_results.json)

## Archived linked-decoder comparison

The following measurements are archived results of the initial packaging comparison. That experiment linked a decoder into a separate test engine for comparison and fetched the downloadable decoder on first use. Its cold-start timings and file sizes describe the tested builds. [Archived raw measurements](results.json)

### Decode latency

Milliseconds on an Apple M1 Max, macOS 27.0.1, Chrome 158.0.8127.89, headless, Defold 1.14.1 release, single-threaded `wasm-web`. Emscripten 4.0.6 linked both WASM decoders from the same libavif 1.4.2 and dav1d 1.5.4 archives. Each mode used the same linked engine and original AVIF bytes. The local server served uncompressed files with HTTP caching disabled. Five fresh contexts per mode each ran one first-use decode and ten serial warm decodes. Mode order rotated between rounds. Each decode created a new Defold RGBA buffer.

| Backend | First decode, median | Warm decode, median | Warm decode, p95 | Warm Lua callback, median |
| --- | ---: | ---: | ---: | ---: |
| Browser | 21.27 | 9.43 | 13.98 | 33.25 |
| Separate WASM | 37.90 | 17.73 | 18.14 | 33.13 |
| Built-in WASM | 30.27 | 17.71 | 18.18 | 18.21 |

Decode time runs from extension dispatch until a complete premultiplied RGBA buffer exists in engine memory. It includes parsing, color conversion, orientation and any cross-heap copy. First-use sidecar timing includes fetch, compilation and instantiation. Lua callback timing runs from `avif.decode()` until the script receives the result and includes Defold's frame scheduling. The built-in decoder executes synchronously on the engine thread. GPU texture upload is outside the measurement.

### First image over a simulated network

Chrome DevTools throttled downloads to 10 Mbit/s with 40 ms latency. The server gzip-compressed the engine JS, main WASM and sidecar ahead of time. Each mode used a fresh context with an empty HTTP cache. Medians cover three launches per mode. Browser and separate WASM ran in the default engine. Built-in used the larger linked engine. The example requests its first image as soon as the game starts.

| Backend | First decode | Navigation to first Lua result | Sidecar requests |
| --- | ---: | ---: | ---: |
| Browser | 21.4 ms | 1.323 s | 0 |
| Separate WASM | 273.9 ms | 1.570 s | 1 |
| Built-in WASM | 30.8 ms | 1.515 s | 0 |

The fallback fetch took 239 ms at the median in the original build. Linking moved the decoder download into startup for every player. The original sidecar implementation deferred that transfer until the first decode. Different artwork, devices, server compression, cache state and network conditions can change these times.

### Bundle size

Sizes are bytes. Each file was independently compressed with gzip level 9 and Brotli quality 11. All engines used the same release SDK and link settings. Engine JS is included in the two overhead rows. Game content, loader and HTML are excluded from those rows. The [raw measurements](results.json) also include the loader sizes.

| Artifact | Raw | gzip 9 | Brotli 11 |
| --- | ---: | ---: | ---: |
| Main WASM, engine without extension | 3,026,948 | 1,235,643 | 939,108 |
| Main WASM, default extension | 3,030,527 | 1,237,019 | 941,039 |
| Main WASM, decoder linked | 3,552,963 | 1,462,977 | 1,121,183 |
| Lazy decoder file | 530,139 | 235,891 | 188,062 |
| Default extension overhead, main WASM + engine JS vs. unextended | 8,629 | 2,845 | 3,186 |
| Additional main WASM + engine JS for linked decoder vs. default | 522,436 | 225,957 | 180,111 |

The default browser path created no secondary WASM heap. For this image, the fallback instance's linear memory grew from 2 MiB to 5.5 MiB. The extension releases its reference to that instance after one idle second and keeps its compiled module available. The RGBA result itself uses 1,769,472 bytes in the engine. Linear-memory capacity excludes browser-native decoder memory, canvas backing, JS objects and GPU allocations.

### Pixel and routing checks

- The sidecar and built-in output matched byte for byte. Chrome's browser output matched every alpha byte and differed by at most 1 RGB level out of 255 (mean absolute channel difference 0.0362). Independent libheif reference points checked orientation, colors and premultiplied transparency.
- Default Chrome decoding made zero sidecar requests. Rejecting AVIF during the capability probe loaded the sidecar once across three requests. When the probe succeeded and the illustration failed, three decodes again shared a single fallback download.
- Firefox 161 decoded through both `createImageBitmap` and the HTML image fallback with identical output and zero sidecar requests. Rejecting both image APIs triggered a single sidecar fetch across three decodes. Its linked and separate WASM outputs matched exactly.
- Apple WebKit on macOS 27.0.1 decoded through the browser, sidecar and built-in paths in a WKWebView. Native and linked modes made zero sidecar requests. The sidecar loaded once across two decodes. Both WASM outputs matched the Chrome reference.
- The threaded Defold web engine (`wasm_pthread-web`) also passed the Chrome routing and pixel checks. The tables above cover the single-thread engine.

## Run the current benchmark

Build the benchmark scene from the project root with a compatible Extender service. The extension includes the standalone decoder. The runner needs Node.js, Playwright and Google Chrome.

```sh
java -jar "$BOB_JAR" --platform wasm-web --architectures wasm-web --variant release \
  --archive --settings benchmark/benchmark.project --bundle-output /tmp/avif-default build bundle
node benchmark/run.cjs --default /tmp/avif-default/ExtensionAVIF \
  --network --output /tmp/avif-results.json
```

The runner exercises the production automatic route in both arms. It lets Chrome decode AVIF in one arm and simulates a failed AVIF probe in the other. It separately rejects just the artwork after a successful probe to verify on-demand fallback. It checks full-frame output, fallback request counts and timing. The optional `--network` pass uses a cold HTTP cache and simulated network conditions. Set `PLAYWRIGHT_MODULE` for a local Playwright installation or pass `--baseline DIRECTORY` to include the sizes of an identically linked stock engine. [Native decoder measurements](native.md)
