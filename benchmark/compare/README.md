# Shared Defold texture benchmark

This scene accepts one codec and texture API per launch. Each sample decodes from a compressed Lua string and creates a new 768 × 576 texture. File reads, resource cleanup and explicit Lua garbage collection occur outside the timer. Samples run on successive update frames. Pixel probes check dimensions, channel count, orientation, the sun, the lake and a partially transparent edge.

| Codec option | Texture API |
| --- | --- |
| `avif-native`, `avif-browser`, `avif-sidecar` | `gui` runs `avif.new_gui_texture`. `resource` runs `resource.create_texture` directly from the decoded buffer. |
| `png-load`, `jpeg-load` | `gui` runs `image.load` followed by `gui.new_texture`. |
| `png-buffer`, `jpeg-buffer` | `resource` runs `image.load_buffer` followed by `resource.create_texture`. |

For native, run the engine with `--config=compare.codec=CODEC --config=compare.sink=SINK --config=compare.iterations=11 --config=compare.output=/absolute/result.json` before the path to `game.projectc`. On web use `?codec=CODEC&sink=SINK&iterations=11`. The result is published to `window.avifCompareResult`, or `window.avifCompareError` on failure. Build with Bob's `--settings benchmark/compare/compare.project`.

## Measurements

- `decode_ms` is time inside the synchronous built-in image call, or AVIF extension dispatch to pixel readiness. The AVIF timer includes any needed sidecar fetch and instantiation. It excludes time spent waiting for Defold to dispatch or deliver the result.
- `ready_ms` is wall time from the Lua request until Lua receives pixels. For AVIF, Defold's update scheduling and callback delivery contribute to this interval.
- `upload_ms` is wall time spent in the texture creation call and its Lua argument setup. It measures the CPU-side API return. The driver may complete GPU work later.
- `total_ms` is wall time from the Lua request to texture creation returning. Input I/O and GPU presentation are outside the measurement.

## Memory runs

The memory runner uses a separate launch with `--config=compare.memory=true` on macOS or `?memory=1` on web. The compressed input stays in Lua for the whole run. All decoder and texture calls are the same as in the latency benchmark.

| Phase | Retained by the script |
| --- | --- |
| `baseline` | Input bytes, before the first decode. The scene has updated for five frames and completed a Lua GC cycle. |
| `decoding` | A serial burst. The previous texture is released before the next request. |
| `loaded` | Input bytes and the last texture. The final callback has returned, its decoded CPU buffer is out of scope, and Lua GC has run. |
| `released` | Input bytes after the final texture release and another Lua GC. Drivers sample idle memory after two seconds, allowing the separate WASM decoder to release its heap reference. |

The native driver samples the marker file `<compare.output>.phase`. The scene holds the baseline for one second, the loaded texture for 300 ms, and the released phase for two seconds. On web the driver reads `window.avifMemoryPhase` and sets `window.avifMemoryNext = true` to advance from each hold. Set `--config=compare.control=true` or `&control=1` to run a matching idle control with input bytes retained and one update frame per requested iteration. It skips decoder and texture creation calls.

## Fixtures

The AVIF is the 20,492-byte file used by the example. The 96,167-byte PNG is its original RGBA artwork. Both include transparent corners. The 61,056-byte JPEG uses the same source artwork composited onto the example background. Its three-channel texture has 25% fewer output bytes than RGBA. PNG and JPEG use Defold's `premultiply_alpha=true` and `flip_vertically=true` so their buffers have the same row order as the AVIF extension.

The JPEG was generated with Pillow 12.1.0 from the project root.

```python
from PIL import Image

source = Image.open("example/http/web/images/ridgeline.png").convert("RGBA")
opaque = Image.new("RGBA", source.size, (13, 28, 34, 255))
opaque.alpha_composite(source)
opaque.convert("RGB").save("benchmark/compare/ridgeline.jpg",
                           quality=90, subsampling=0, optimize=True)
```
