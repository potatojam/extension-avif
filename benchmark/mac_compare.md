# macOS texture creation benchmark

For this 768 × 576 illustration, PNG had the shortest warm decode and texture-creation times on Apple Silicon. The AVIF used 20,492 input bytes, compared with 96,167 for the lossless RGBA PNG and 61,056 for the opaque JPEG. On the game-object path, the native AVIF worker produced pixels in **3.52 ms**. Defold's synchronous `image.load_buffer` took **1.61 ms** for PNG and **3.19 ms** for JPEG.

## Measured times

Defold 1.14.1 release, arm64, Apple M1 Max, macOS 27.0.1. Elapsed times are milliseconds. “Total” starts at the Lua decode request and ends when the texture-creation call returns.

| Decoder | Texture API | First decode | First total | Warm decode | Warm pixels in Lua | Warm create texture | Warm total | Warm total p95 | Peak RSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| AVIF · `avif.decode` | `avif.new_gui_texture` | 3.92 | 8.21 | 3.58 | 15.14 | 1.34 | 16.51 | 20.79 | 104.5 |
| PNG · `image.load` | `gui.new_texture` | 2.04 | 4.65 | 1.76 | 1.76 | 1.34 | 3.11 | 3.34 | 103.9 |
| JPEG · `image.load` | `gui.new_texture` | 3.46 | 6.07 | 3.34 | 3.34 | 1.34 | 4.69 | 4.86 | 101.8 |
| AVIF · `avif.decode` | `resource.create_texture` | 3.96 | 8.15 | 3.52 | 15.17 | 1.34 | 16.52 | 18.93 | 104.6 |
| PNG · `image.load_buffer` | `resource.create_texture` | 1.91 | 4.52 | 1.61 | 1.61 | 1.34 | 2.96 | 3.30 | 104.1 |
| JPEG · `image.load_buffer` | `resource.create_texture` | 3.43 | 6.07 | 3.19 | 3.19 | 1.34 | 4.53 | 4.75 | 103.0 |

AVIF returns control to Lua while Defold's job system decodes. Lua receives the result on an engine update, so the gap between pixel readiness and texture creation depends on frame timing. PNG and JPEG decode synchronously on the calling thread. The texture-creation column measures the API call through its return. GPU completion, atlas creation and the subsequent frame draw occur outside the timer.

Each case had five fresh engine launches. Each launch loaded the encoded bytes before timing, decoded once for the first-use sample and ten more times for warm samples. Case order rotated between rounds. Each sample created a new texture. The benchmark released the previous texture and ran Lua garbage collection outside the timed interval. Medians use five first-use samples or fifty warm samples per row. P95 uses nearest rank. Peak RSS is the median whole-process high-water mark per row from Darwin's `/usr/bin/time -l`. It includes Defold and the graphics backend.

The AVIF and PNG paths produced premultiplied RGBA. The JPEG contains the same artwork composited against the example background and produces RGB. The benchmark checks dimensions, orientation, colors and the transparent corner for the alpha-bearing formats. These are measurements of one image on one machine. [Shared benchmark scene](compare/run.lua) · [Raw samples](mac_compare_results.json)

## Reproduce

Build the shared scene with Bob 1.14.1 from the project root. Provide a compatible Extender service for the native extension build.

```sh
java -jar "$BOB_JAR" --platform arm64-macos --architectures arm64-macos --variant release \
  --archive --settings benchmark/compare/compare.project --bundle-output /tmp/mac-image-compare build bundle

app="/tmp/mac-image-compare/Extension AVIF.app"
exe=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$app/Contents/Info.plist")
python3 benchmark/mac_compare.py --engine "$app/Contents/MacOS/$exe" \
  --project "$app/Contents/Resources/game.projectc" --output /tmp/mac-image-results.json
```

The runner opens short-lived Defold windows to exercise the graphics backend. `--rounds` and `--iterations` control sampling.
