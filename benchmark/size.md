# Decoder size audit

The standard and pthread Defold 1.14.1 HTML5 release engines both keep the AVIF software codec in the same standalone `avif/decoder.wasm`. Their main WASM symbol maps contain the browser bridge and no libavif or dav1d decoder functions. In the standard build, the engine WASM and JavaScript for both Lua APIs add **5,794 gzip bytes** over the stock engine. Including the merged HTML and loader brings the startup difference to **6,867 gzip bytes**. Adding the texture API cost **2,927 gzip bytes** over the pixel-only engine. Browsers passing the AVIF probe make zero fallback requests for the example. [Engine comparison and historical bundle hashes](texture_bundle_sizes.json)

## Downloadable decoder

The current decoder saves **32,494 bytes raw, 13,213 bytes gzip and 11,169 bytes Brotli** over the preceding release. The compressed sizes below use gzip level 9 and Brotli quality 11 on each standalone WASM.

| Fallback build | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Original downloadable decoder | 530,139 | 235,891 | 188,062 |
| Preceding release, 8/10/12-bit | 515,949 | 220,053 | 181,575 |
| Current release, 8/10/12-bit | **483,455** | **206,840** | **170,406** |
| Same build limited to 8-bit, experimental | 403,429 | 183,498 | 155,521 |

The fallback already sets dav1d to one task thread and one frame context, including when a game uses the pthread engine. Making those limits explicit in the private WASM build let the optimizer discard multi-thread code. The other cut removed the C formatted-I/O implementation used for internal diagnostic text. The Lua errors still carry libavif's public result strings. Most code uses `-Oz` and link-time optimization. The YUV-to-RGBA conversion file uses `-O2` because optimizing that loop for size hurt 10-bit decoding. [Build configuration](../tools/build_codecs.py) · [Per-source compiler settings](../tools/sidecar.cmake)

The final link selected 25 of 27 libavif archive members and 48 of 51 dav1d members, then discarded unreachable functions. The module contains the AVIF reader, transforms, a portable scaler, pixel conversion and the low- and high-bit-depth AV1 decoder. The symbol map confirms removal of formatted I/O and excludes the AVIF writer, encoder backends, JPEG, PNG, XML and sharp-YUV. The only host import handles memory growth. In the preceding release, toggling dav1d's `trim_dsp` produced byte-identical WASM. The fallback uses portable C with assembly disabled. [Final link and exports](../tools/build_sidecar.py)

An 8-bit-only dav1d would save another **14,885 Brotli bytes**, but rejected 24 images that the release decoded, including 10- and 12-bit inputs. The distributed fallback keeps both bit-depth implementations.

### Decode time and memory

Warm software decode in milliseconds, **preceding → current**. Each row gives the median of three fresh pairs of WASM instances per browser and fixture. Each instance decoded six warmups and eleven timed samples, alternating build order. The timer covered the exported decode, including allocation, color conversion and orientation. Input copying, fetching, GPU upload and hashing were outside the timer. The host was an Apple M1 Max running macOS 27.0.1 with Chrome 158.0.8127.89, Firefox 161.0 and system WebKit in a WKWebView. [Trial medians, heap sizes and full RGBA hashes](wasm_fallback_results.csv)

| Fixture | Chrome | Firefox | WebKit | WASM heap, both (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Ridgeline, 8-bit with alpha | 16.33 → 16.52 | 17.88 → 17.66 | 16.14 → 16.22 | 5.50 |
| Kodak, 8-bit 4:2:0 | 20.45 → 19.94 | 21.76 → 21.42 | 19.90 → 20.00 | 3.44 |
| Seine, 1280 × 960, 10-bit 4:2:0 | 68.46 → 62.03 | 72.64 → 64.44 | 66.84 → 63.34 | 10.31 |
| Cosmos, 10-bit 4:4:4 | 34.42 → 33.76 | 36.78 → 35.78 | 34.70 → 34.00 | 6.44 |
| Weld, 12-bit | 12.38 → 12.51 | 12.68 → 12.46 | 11.60 → 11.78 | 9.19 |
| Domino January badge | 7.65 → 7.84 | 9.30 → 9.44 | 8.16 → 8.44 | 2.06 |
| Domino January background | 95.34 → 94.91 | 99.12 → 100.52 | 97.34 → 98.90 | 15.50 |

A separate RSS test loaded Ridgeline into eleven successive Defold sprite textures per launch. It used the same single-thread web bundle with each decoder, five fresh Chrome launches per build, alternating which build ran first. Median peak renderer RSS above the running game's baseline went from **26.3 MiB** (range 21.3–27.6) to **24.2 MiB** (22.3–29.3). The overlapping ranges leave the size of any RSS improvement uncertain. The GPU process peak increase was 5.3 MiB in both builds. Both decoder heaps reached 5.5 MiB and were collected after the textures were released, the instance idled and a V8 collection ran. [Per-launch RSS and heap observations](wasm_fallback_rss.csv) · [OS sampling method](web_texture.md#what-the-tests-measure)

### Compatibility and packaging

The two releases agreed on all 134 inputs. The 122 accepted files produced identical dimensions and full RGBA hashes, and the 12 rejected files produced identical public errors. The corpus included 72 game assets, alpha, monochrome, 8/10/12-bit images, chroma subsampling, crops, rotation, grids and two four-tile AV1 film-grain images. Error buffer capacities from zero to 192 bytes were checked separately. [Pixel and error comparison](../tests/sidecar.cjs)

Bob 1.14.1 resolved the new extension ZIP in a separate consumer project. Both web bundles contained the same single `avif/decoder.wasm` with the startup probe ahead of the engine loader. The main engine, JavaScript, loader and HTML were byte-identical to their preceding versions for each target. GUI and resource texture checks passed in headless Chrome for browser decoding and forced fallback on WebGL 1 and 2, on both standard and pthread engines. [Defold integration test](../tests/texture_web.cjs)

## Native libraries

| Target | What the audit found and measured |
| --- | --- |
| macOS and iOS | The release linker already removed the AVIF writer. Removing its object from the four distributed Apple archives saved 175,496 bytes before ZIP compression. On arm64 macOS, the link map attributed 87,470 bytes of live code and data to libavif, 882,760 to dav1d and 11,322 to libyuv. |
| Android | Keeping sections reachable from the decoder and hiding internal codec symbols reduced the stripped engine by 367,232 bytes on arm64, 194,560 on ARMv7 and 447,568 on x86_64. The three release engines linked, and arm64 passed pixel checks on the emulator. |
| Windows x64 | Pruning unreachable libavif and libyuv functions before packaging reduced the release engine from 10,332,672 to 10,031,616 bytes. The packaged libraries contain regular COFF objects. The final build matched the previous pixels on 12 fixtures under Wine. |
| Linux | The arm64 and x86_64 archives already used reachability pruning. Both reproduced byte-for-byte. |

The first pruning pass reduced the pixel-only extension ZIP from **9,469,922 to 7,462,003 bytes**. The ZIP with both Lua APIs subsequently measured **7,469,280 bytes**. Enabling dav1d trimming and adding the native 10-bit converter brought it to **7,111,910 bytes**. The smaller web fallback brings the all-ABI ZIP to **7,098,834 bytes**. Each game links its target's libraries. In matched arm64 macOS Defold 1.14.1 release links with both APIs and `strip -x`, the engine shrank from **4,805,336 to 4,740,136 bytes**. The two web ABIs share the same downloadable WASM. [Linked size by target](native-alternatives.md#shipped-native-changes) · [Shipped binary checksums](../tools/codecs.sha256)

## Reproduce the web linker audit

From the project root, use the Defold Emscripten SDK and its normal build environment.

```sh
python3 tools/build_codecs.py --platform wasm-web --emsdk "$EMSDK"
python3 tools/build_sidecar.py --emxx "$EMSDK/upstream/emscripten/em++" --audit
shasum -c tools/codecs.sha256
node tests/web_preload.cjs
git show 16fe41a:extension-avif/res/web/avif/decoder.wasm > /tmp/avif-before.wasm
node tests/sidecar.cjs /tmp/avif-before.wasm extension-avif/res/web/avif/decoder.wasm \
  build/avif-codecs/src/libavif/tests/data example/assets/ridgeline.avif
```

In `build/sidecar-lib/`, inspect `decoder.members.tsv` for which archive members were pulled in and why, `decoder.map` for the link map, and `decoder.wasm.symbols` for the functions that survived WASM optimization. All three files and the intermediate static libraries stay in the build directory. The shipped decoder's SHA-256 is `88eb770a4c28958798c57cc12addfccd79164687159cd5dd92e48a886a3ac8db`. Both a clean build and an in-place rebuild over the preceding release reproduced it.
