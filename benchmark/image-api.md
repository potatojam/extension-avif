# AVIF and Defold's image API on macOS and web

PNG decoded fastest on both platforms for this 768 × 576 illustration. The transparent AVIF was 20,492 bytes, 79% smaller than the 96,167-byte PNG. The 61,056-byte JPEG uses the same artwork composited against the example background. These results cover one image on an M1 Max with Defold 1.14.1 and Chrome 158. The web measurements predate the final fallback size and startup changes. The linked row records the earlier packaging experiment. [Current web delivery measurements](README.md)

| Platform | Decoder | GUI decode (ms) | GUI through texture creation (ms) | Sprite decode (ms) | Sprite through texture creation (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| macOS | AVIF, native extension | 3.58 | 16.51 | 3.52 | 16.52 |
| macOS | PNG, Defold image | 1.76 | 3.11 | 1.61 | 2.96 |
| macOS | JPEG, Defold image | 3.34 | 4.69 | 3.19 | 4.53 |
| Chrome | AVIF, browser | 7.82 | 32.99 | 8.05 | 33.10 |
| Chrome | AVIF, downloadable WASM | 17.20 | 33.02 | 17.14 | 33.01 |
| Chrome | AVIF, WASM linked into the engine | 16.73 | 17.28 | 16.90 | 17.41 |
| Chrome | PNG, Defold image | 4.98 | 5.17 | 5.11 | 5.31 |
| Chrome | JPEG, Defold image | 6.04 | 6.17 | 6.09 | 6.24 |

Each cell is a median of 50 warm samples across five fresh engine launches or browser contexts. Decode ends when CPU pixels are ready. The second time for each texture includes callback delivery to Lua and ends when the texture API returns. Source-image transfer, GPU completion and presentation are outside the timers. The GUI uses `image.load` for PNG and JPEG. The sprite uses `image.load_buffer`. Both examples upload the same bottom-up orientation. [Benchmark scene and fixture details](compare/README.md)

The memory study measures the same scene before decoding, during texture creation and after releasing the texture. It includes a control that runs the engine without decoding an image. [RSS, physical footprint and pixel buffers](memory.md)

**macOS.** The extension decoded AVIF on a Defold worker. Delivering those pixels to Lua on the next engine update brought the sprite total to 16.52 ms. PNG and JPEG ran synchronously on the engine thread. Whole-process peak RSS for the sprite cases was 104.6 MiB for AVIF, 104.1 MiB for PNG and 103.0 MiB for JPEG. A separate native test of two AVIF implementations measured 3.38 ms for the shipped decoder and 13.01 ms for Apple ImageIO to produce equivalent CPU pixels. [macOS timings, RSS and raw samples](mac_compare.md) · [Apple ImageIO comparison](apple_imageio.md)

**Web.** The browser produced AVIF sprite pixels in 8.05 ms, about twice as fast as either WASM decoder. The linked codec reached the texture API sooner because it ran synchronously on the engine thread. Browser and downloadable WASM results reached Lua on an engine update. Keeping the fallback separate removed 225,957 gzip bytes from the initial engine download. A browser with AVIF support made zero fallback requests. In a separate cold-start test at 10 Mbit/s and 40 ms latency, forcing the downloadable fallback added 55 ms to the first result compared with the linked fallback. [Chrome timings and raw samples](web_compare.md) · [Cold startup, download sizes and fallback tests](README.md)
