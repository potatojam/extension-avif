# Loading an AVIF texture on macOS

On an Apple M1 Max running macOS 27.0.1 and Defold 1.14.1 Metal, both AVIF APIs delivered the example texture to Lua in about **16 ms**. Both use the same worker-thread decoder. For a sprite, the texture API submitted the upload in **0.82 ms**, compared with **0.97 ms** for the pixel API followed by `resource.set_texture()`. The callback still arrived on the next engine update.

## Warm timings

All times are milliseconds. The source is the 768 × 576 translucent ridgeline illustration. The AVIF is 20,492 bytes, the PNG is 96,167 bytes, and the opaque JPEG is 61,056 bytes. Numbers are medians across 50 warm samples per row, ten in each of five fresh processes.

| Destination | API | Decode | Upload submission | Setup + decode + upload | Call through upload |
| --- | --- | ---: | ---: | ---: | ---: |
| GUI | AVIF pixels + GUI helper | 4.12 | 1.23 | 5.79 | 16.37 |
| GUI | AVIF texture | 4.09 | 1.27 | 5.90 | 16.39 |
| GUI | PNG, `image.load` | 1.80 | 1.23 | 3.12 | 3.13 |
| GUI | JPEG, `image.load` | 3.38 | 1.24 | 4.67 | 4.67 |
| Sprite resource | AVIF pixels + `resource.set_texture` | 3.70 | 0.97 | 6.27 | 16.50 |
| Sprite resource | AVIF texture | 3.98 | 0.82 | 6.18 | 16.12 |
| Sprite resource | PNG, `image.load_buffer` | 1.68 | 1.28 | 3.36 | 3.36 |
| Sprite resource | JPEG, `image.load_buffer` | 3.29 | 1.83 | 5.22 | 5.22 |

Both AVIF resource routes started with a fresh 1 × 1 RGBA destination per sample. The setup column includes creating that resource. The PNG and JPEG controls used the decoded pixels to create their resource in one call. GUI tests created a fresh name each time. The timers end at upload submission or callback delivery and exclude HTTP transfer, GPU completion and presentation. [Raw timing samples](mac_texture_timings.json) · [Benchmark scene](compare/run.lua)

Updating the same preallocated 768 × 576 sprite resource for every decode brought median upload submission to **0.62 ms** with `avif.load_texture()` and **0.90 ms** with `avif.decode()` plus `resource.set_texture()`. Median call through upload was **16.76 ms** and **16.52 ms** respectively. [Same-size resource reuse samples](mac_texture_reuse.json)

## Memory during 20 successive textures

Each cell is MiB above the same process's pre-decode baseline, using the median of three fresh launches. The sampled peak was taken during the workload, the held reading after collection with the last texture still allocated, and the released reading about two seconds after releasing it. Processes sampled at roughly 5 ms intervals can miss short-lived allocations. The idle control grew by 0.02 MiB at peak.

| Destination | API | Peak RSS (range) | Held RSS | Released RSS | Peak physical footprint |
| --- | --- | ---: | ---: | ---: | ---: |
| GUI | AVIF pixels | 11.78 (11.50–12.23) | 8.77 | 6.08 | 13.55 |
| GUI | AVIF texture | 13.48 (10.73–15.34) | 11.97 | 9.61 | 19.84 |
| GUI | PNG | 11.03 (9.06–12.61) | 5.97 | -0.23 | 19.06 |
| GUI | JPEG | 9.83 (8.36–9.92) | 5.75 | -0.58 | 14.88 |
| Sprite resource | AVIF pixels | 10.39 (9.92–11.52) | 8.23 | 7.41 | 20.66 |
| Sprite resource | AVIF texture | 13.78 (12.16–13.98) | 10.41 | 10.56 | 15.25 |
| Sprite resource | PNG | 11.38 (11.25–11.59) | 8.22 | 7.58 | 22.50 |
| Sprite resource | JPEG | 10.14 (9.48–10.62) | 6.81 | 5.19 | 14.00 |

The texture API had a higher median peak RSS in this run. The two GUI ranges overlapped. On native platforms each route still needs a 1.6875 MiB RGBA output for this image. The texture API uses temporary native memory that the extension releases before the callback. The pixel API gives Lua ownership of a Defold buffer and leaves its lifetime to the caller. [Raw RSS, footprint and kernel high-water marks](mac_texture_memory.json)

## Reproduce

Build the release engine with the extension and the game content with Bob's `--settings benchmark/compare/compare.project`. From the project root run the following commands with paths to your executable and compiled project.

```sh
python3 benchmark/mac_compare.py --compare-texture-apis --engine "$ENGINE" \
  --project "$PROJECTC" --rounds 5 --iterations 11 --output /tmp/avif-mac-timing.json
python3 benchmark/mac_compare.py --reuse-resource --engine "$ENGINE" \
  --project "$PROJECTC" --rounds 5 --iterations 11 --output /tmp/avif-mac-reuse.json
python3 benchmark/mac_memory.py --compare-texture-apis --engine "$ENGINE" \
  --project "$PROJECTC" --rounds 3 --iterations 20 --output /tmp/avif-mac-memory.json
```
