# Decoder size audit

The standard and pthread Defold 1.14.1 HTML5 release engines both keep the AVIF software codec in the same standalone `avif/decoder.wasm`. Their main WASM symbol maps contain the browser bridge and no libavif or dav1d decoder functions. In the standard build, the engine WASM and JavaScript for both Lua APIs add **5,794 gzip bytes** over the stock engine. Including the merged HTML and loader brings the startup difference to **6,867 gzip bytes**. Adding the texture API cost **2,927 gzip bytes** over the pixel-only engine. Browsers passing the AVIF probe make zero fallback requests for the example. [Per-file sizes and hashes for both web targets](texture_bundle_sizes.json)

## Downloadable decoder

All sizes are bytes. The compression columns use gzip level 9 and Brotli quality 11 on the same WASM.

| Fallback build | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Previous release | 530,139 | 235,891 | 188,062 |
| Current release | 515,949 | 220,053 | 181,575 |
| Smallest tested size-first variant | 496,311 | 214,325 | 176,648 |

The linker first selected 25 of 27 libavif archive members and 47 of 51 dav1d members. It never selected libavif's `write.c.o` or `diag.c.o`. The current build compiles both libraries with `-Os -flto`, links the decoder with `-Oz -flto` and discards unreachable functions within the selected objects. It omits libavif's internal detailed error formatting. Lua receives the same public error messages. The final function map has 862 defined functions, down from 928. It includes the libavif container reader, transforms, pixel conversion, a portable scaler, and dav1d's low- and high-bit-depth AV1 decoding. The audited map contains no AVIF writer, encoder backend, JPEG, PNG, XML or sharp-YUV functions. The module has one host import for memory growth. [Codec build flags](../tools/build_codecs.py) · [Final link and exports](../tools/build_sidecar.py)

The size-first variant also used `-Oz` when compiling the libraries. It saved another 5,728 gzip bytes but slowed the tested 10-bit 4:2:0 decode by about 15%. Across 25 warm Node samples of a 1204 × 800 fixture, the selected build took 59.39 ms versus 59.36 ms for the previous release. The corresponding 12-bit 4:4:4 test took 77.31 ms versus 77.60 ms. These are isolated software decoder timings. The browser delivery test measures request-to-pixels in Defold. [Shipping web benchmark](README.md)

The final WASM was compared with the previous release on 58 AVIF inputs from the pinned libavif test data and the example. All 46 accepted inputs produced identical dimensions and full RGBA hashes. The 12 rejected inputs reported the same errors. The test corpus includes alpha, monochrome, high bit depth, subsampling, crops, rotation and grids.

## Native libraries

| Target | What the audit found and measured |
| --- | --- |
| macOS and iOS | The release linker already removed the AVIF writer. Removing its object from the four distributed Apple archives saved 175,496 bytes before ZIP compression. On arm64 macOS, the link map attributed 87,470 bytes of live code and data to libavif, 882,760 to dav1d and 11,322 to libyuv. |
| Android | Keeping sections reachable from the decoder and hiding internal codec symbols reduced the stripped engine by 367,232 bytes on arm64, 194,560 on ARMv7 and 447,568 on x86_64. The three release engines linked, and arm64 passed pixel checks on the emulator. |
| Windows x64 | Pruning unreachable libavif and libyuv functions before packaging reduced the release engine from 10,332,672 to 10,031,616 bytes. The packaged libraries contain regular COFF objects. The final build matched the previous pixels on 12 fixtures under Wine. |
| Linux | The arm64 and x86_64 archives already used reachability pruning. Both reproduced byte-for-byte. |

Pruning reduced the pixel-only extension ZIP from **9,469,922 to 7,462,003 bytes**. The ZIP containing both APIs is **7,469,280 bytes**. This ZIP includes all supported native ABIs. Each released game links the libraries for its target. On arm64 macOS, the release engine with both APIs measured 7,075,432 bytes, 1,568 bytes more than the pixel-only version under the same link settings. The two web ABIs share one downloadable WASM file. Native builds retain SIMD acceleration and the decoder supports 8-, 10- and 12-bit AVIF. [Native conversion benchmarks](native.md) · [Shipped binary checksums](../tools/codecs.sha256)

## Reproduce the web linker audit

From the project root, use the Defold Emscripten SDK and its normal build environment.

```sh
python3 tools/build_codecs.py --platform wasm-web --emsdk "$EMSDK"
python3 tools/build_sidecar.py --emxx "$EMSDK/upstream/emscripten/em++" --audit
shasum -c tools/codecs.sha256
node tests/web_preload.cjs
```

In `build/sidecar-lib/`, inspect `decoder.members.tsv` for which archive members were pulled in and why, `decoder.map` for the link map, and `decoder.wasm.symbols` for the functions that survived WASM optimization. All three files and the intermediate static libraries stay in the build directory. The shipped decoder's SHA-256 is `bd3f0ce4bf2275196c8cba1fee48e64a78e9489e1705e0acf1dc921052480152`.
