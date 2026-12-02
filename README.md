# extension-avif

Use `avif.load_texture()` to display a still AVIF in a Defold GUI node or game-object sprite. Use `avif.decode()` when Lua needs the decoded pixels. Open `game.project` in Defold 1.14.1 and choose **Project → Build**. Each panel starts with the bundled AVIF using the pixel API. **HTTP AVIF** displays the same 768 × 576 artwork using the texture API and **HTTP PNG** uses Defold's `image` module.

![The GUI shows the bundled AVIF through avif.decode and the sprite shows an HTTP AVIF through avif.load_texture](docs/example.png)

## Add it to a game

Copy the `extension-avif/` directory into your project. When using a ZIP URL as a Defold library dependency, the project's `[library] include_dirs = extension-avif` setting exposes only the extension. Use `python3 tools/package_library.py` to produce the extension-only ZIP in `build/extension-avif.zip`. Prebuilt codecs are included. Put your AVIF in **Project → Custom Resources** to read it with `sys.load_resource()`, or pass the binary response from `http.request()`.

In a GUI script, choose a dynamic texture name and assign the returned texture to the node when it is ready.

```lua
local function loaded(self, image)
    self.request = nil
    if image.error then
        print(image.error)
        return
    end
    gui.set_texture(gui.get_node("preview"), image.texture)
end

function init(self)
    local bytes = assert(sys.load_resource("/example/assets/ridgeline.avif"))
    self.request = assert(avif.load_texture(bytes, { gui = "picture" }, loaded))
end

function final(self)
    if self.request then avif.cancel(self.request) end
end
```

For a sprite, create a dynamic texture resource, then pass its path hash as the destination. A 1 × 1 RGBA texture is enough to start. Wrap the resource in a one-frame atlas and assign the atlas to the sprite. Later loads can update the same resource. The example includes the atlas setup, normalized UVs and cleanup. [Game-object example](example/landscape.script) · [GUI example](example/gallery.gui_script)

```lua
self.texture = resource.create_texture("/portrait.texturec", {
    type = graphics.TEXTURE_TYPE_2D, format = graphics.TEXTURE_FORMAT_RGBA,
    width = 1, height = 1,
})
self.request = assert(avif.load_texture(bytes, { resource = self.texture }, function(self, image)
    self.request = nil
    if image.error then
        print(image.error)
        return
    end
    -- A sprite whose atlas references self.texture now samples the new image.
    print(image.width, image.height)
end))
```

## Load a texture over HTTP

On web, serve the HTML5 bundle normally and click **HTTP AVIF** or **HTTP PNG** beneath either image. Bob includes both files in the bundle's `images/` directory. For an editor or native macOS run, start the example's image server from the project root and click the same buttons.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory example/http/web
```

Each HTTP button starts a GET for its panel. After a successful response, **HTTP AVIF** passes `response.response` to `avif.load_texture()`. **HTTP PNG** uses `image.load()` to produce the string accepted by `gui.new_texture()`, or `image.load_buffer()` to produce the buffer used to update the sprite's texture resource. The previous texture stays visible while its replacement downloads. Click the button again to retry an error. [HTTP request and response handling](example/image_source.lua) · [Defold image API](https://defold.com/ref/image-lua/)

To serve your own images, set `example.http_base_url` in `game.project` to the server's base URL. The example appends `/images/ridgeline.avif` or `/images/ridgeline.png`. On a phone, use a server reachable from that device. A browser making a cross-origin request needs the image server to allow the game's origin.

## Performance against Defold's image API

For a 768 × 576 sprite on an M1 Max, both AVIF APIs delivered the texture in about **16 ms** on macOS Metal. PNG via `image.load_buffer()` took **3.36 ms** through upload and JPEG took **5.22 ms**. In Chrome, decoding and uploading into a fresh sprite resource took **7.40 ms** of work with the browser texture path and **8.33 ms** with the browser pixel API. Both delivered the texture in about **33 ms** through Defold's frame loop. The AVIF used 79% fewer encoded bytes than the PNG and retained transparency. [macOS measurements](benchmark/mac_texture.md) · [WebGL measurements](benchmark/web_texture.md) · [Earlier linked-WASM comparison](benchmark/image-api.md)

## Lua API

| Function | Behavior |
| --- | --- |
| `avif.decode(bytes, callback [, backend])` | Queues a decode and returns a request ID. Returns `nil, reason` if admission fails. Omit the backend to select automatically. |
| `avif.load_texture(bytes, target, callback [, backend])` | Queues a decode and texture upload. Use `{ gui = name }` in a GUI script or `{ resource = path }` for a writable 2D RGBA texture resource created by your game. Returns a request ID or `nil, reason`. |
| `callback(self, result)` | Runs in the submitting script's context. Both APIs return `id`, `width`, `height`, `backend` and `decode_ms` on success, or `id` and `error` on failure. Pixel results include `buffer`. Texture results include the destination hash `texture`, upload method `upload`, and time `upload_ms`. |
| `avif.cancel(id)` | Returns true for a pending request and suppresses its callback. A native decode already running releases its buffers after the worker finishes. |
| `avif.new_gui_texture(id, result)` | Uploads a successful result directly from its buffer in a GUI script. Returns true on success or `false, gui_result_code` on a GUI error. Use `gui.delete_texture(id)` when replacing it in a long-lived scene. |

**Pixels.** `avif.decode()` returns a Lua-owned Defold buffer with one packed `rgba` stream, four unsigned bytes per pixel, premultiplied alpha, bottom row first. Read it with `buffer.get_stream(result.buffer, "rgba")`, pass it to `avif.new_gui_texture()`, or pass it to `resource.create_texture()`. Dropping the last Lua reference makes it eligible for collection.

**Textures.** `avif.load_texture()` creates a named dynamic GUI texture or updates it in place. The scene owns the texture. Use `gui.delete_texture()` to release it early. For a sprite, pass a game-owned, single-mipmap 2D texture resource. Release the atlas and texture with `resource.release()` when finished. A request whose destination was deleted or replaced reports an error. Cancel a pending request with `avif.cancel(id)` to suppress its callback.

The `upload` field identifies the data submitted to the graphics API. `"bitmap"` means a browser image source, `"sidecar"` means RGBA in the downloadable module's heap, and `"pixels"` means temporary RGBA pixels uploaded by Defold. Native platforms decode on a worker, upload on the engine thread and free the allocation before calling Lua.

`decode_ms` measures dispatch to decoded image readiness, including any fallback wait after dispatch. `upload_ms` measures preparing the destination and submitting its upload on the engine thread. GPU completion and callback scheduling are outside those timers.

The software decoder reads still AVIF, including 8-, 10- and 12-bit input, alpha, clean aperture, rotation and mirroring. Its output is 8-bit RGBA. Animated playback, ICC color management and HDR tone mapping are outside the software decoder's scope. Browser color conversion can differ. The software decoder bounds coded images at 8,192 pixels per axis and 16,777,216 pixels total. Input is limited to 32 MiB per image. The queue retains up to 32 requests and 64 MiB of compressed input, with one active output allocation.

## Web delivery

The extension merges an inline probe into the `<head>` of Defold's `index.html`. While the engine loads, the probe decodes a 2 × 2 AVIF using `createImageBitmap`, then tries an HTML image if needed. The engine starts independently. A successful probe selects the browser decoder and makes zero fallback requests. A negative probe immediately starts downloading and compiling `avif/decoder.wasm`, even before the game requests its first image. If a browser passes the probe but rejects an individual file, the extension downloads the same fallback on demand.

The WebGL texture API uploads the browser's decoded `ImageBitmap` or `HTMLImageElement` directly into the Defold texture. The downloadable decoder uploads straight from its own WASM heap. Both paths avoid canvas readback and a full-size RGBA copy into Defold's WASM heap. The pixel API uses a canvas readback for browser images or copies pixels once from the fallback heap into the Lua-owned Defold buffer.

Repeated updates of the same size and compatible format reuse the GPU texture. On a resize or format change, the old texture stays live until the replacement uploads successfully. Keep the resource path as the destination because its underlying graphics handle can change. The example includes GLSL ES 1.00 shaders along with its WebGL 2 shaders so it also runs on WebGL 1.

The compiled fallback is cached for the page lifetime. Its instance is reused during a decode burst. After one idle second the extension releases its reference to the instance so the browser can reclaim the secondary heap. The fallback runs on the calling JS thread, including in the standard single-threaded bundle.

Both standard and pthread HTML5 builds use this single downloadable software decoder. It occupies **206,840 bytes gzip** or **170,406 bytes Brotli** and supports 8-, 10- and 12-bit AVIF. Deploy the bundle's `avif/` directory alongside the game, preserve the merged head in custom HTML templates, and serve the decoder as `application/wasm` for streaming compilation. [Decoder size and browser timings](benchmark/size.md#downloadable-decoder)

Omit the backend or pass `"auto"` for browser-first selection with fallback. Tests can pass `"browser"` or `"sidecar"` to select one web decoder explicitly. A native target accepts `"auto"` and `"native"`.

## Native size and memory

libavif parses the container and dav1d decodes AV1. Native builds enable dav1d's `trim_dsp` to discard kernels superseded by instructions guaranteed on each target. Four libyuv entry points handle common 8-bit 4:2:0 and 4:4:4 textures. A fifth converts opaque 10-bit 4:2:0 directly into the RGBA8 output when the color matrix and chroma position are supported. Android and Linux ship one pruned decoder archive per ABI. Windows ships pruned libavif and libyuv archives alongside dav1d. Apple builds use the release linker to strip unused functions. The downloadable web decoder uses portable conversion. [Linker audit and WASM comparison](benchmark/size.md)

The extension retains the compressed Lua string, parses the header to allocate the output buffer, and schedules native decoding on Defold's job system. On the fast path, color conversion, premultiplication and bottom-up row order are handled while writing the final buffer. Aligned crops can borrow the decoded planes. Quarter turns and odd subsampled crop offsets can require temporary RGBA storage. The GUI integration uses Defold's dynamic texture entry points to avoid a whole-image Lua string and an extra row flip. Their internal signatures were verified against Defold 1.14.1 and should be checked when updating the engine. [GUI compatibility declarations](extension-avif/src/gui_texture.h)

On an M1 Max, the two native changes reduced warm decode time for a 1280 × 960 opaque 10-bit 4:2:0 image from **20.05 to 5.61 ms**, with peak process RSS of **12.77 and 12.78 MiB** respectively. The 8-bit gallery image took **3.31 and 3.27 ms**, with **11.66 MiB** peak RSS in both builds. The stripped arm64 macOS Defold release engine shrank by **65,200 bytes**. [Measurements for the shipped changes](benchmark/native-alternatives.md#shipped-native-changes) · [Native pixel checks](benchmark/native.md)

In the matched macOS Metal test, peak process RSS rose **13.78 MiB** for the texture API and **10.39 MiB** for the pixel API over 20 fresh sprite destinations. Each native decode needs **1.6875 MiB** of RGBA for this image. In Chrome, the browser texture path avoided that Defold allocation and the canvas readback. Across 11 fresh sprite textures, the median peak renderer RSS rose **8.8 MiB** on the texture path and **33.0 MiB** on the pixel path. GPU-process RSS rose **5.2 MiB** for both. [macOS RSS and physical footprint](benchmark/mac_texture.md) · [Chrome RSS](benchmark/web_texture.md) · [Earlier single-image and linked-decoder measurements](benchmark/memory.md)

## Platforms and verification

| Defold 1.14.1 target | Verification |
| --- | --- |
| macOS arm64 and x86_64 | Both APIs passed on Apple Silicon and under Rosetta. The Metal example's GUI and sprite renders matched pixel-for-pixel between APIs. |
| Windows x86_64 | Both APIs passed on a physical Windows 11 Pro 25H2 PC with a GeForce GTX 1660 Ti. The release regression scene exited with code 0. Automation Bridge drove the gallery on an inactive Win32 desktop and captured the GUI and sprite. The example also rendered under Wine 11 on Rosetta. |
| Linux arm64 and x86_64 | Both release engines passed the GUI, resource and CPU pixel tests with Mesa/Xvfb. |
| Android arm64, ARMv7 and x86_64 | Full custom engines linked for all three ABIs. Both APIs passed on an arm64 API 36 emulator. |
| iOS arm64 device and arm64 simulator | Both release engines linked. Both APIs passed on an iOS 27.2 arm64 simulator. |
| HTML5 wasm and pthread wasm | Standard and threaded release engines, automatic routing, fallback requests and pixel comparisons. Browser coverage includes Chrome, Firefox and Apple WebKit. |

The macOS and physical Windows gallery tests used Automation Bridge in separate debug builds. On each host, the tests drove both panels, served four AVIF and two PNG requests over HTTP, and compared the render captures. The bundled AVIF, direct HTTP AVIF and AVIF reloaded after PNG had byte-identical image crops. The game stayed out of focus on both machines.

Defold 1.14.1 debug engines log `ERROR:RESOURCE: Empty resource path` once when the sprite example calls `resource.create_atlas()`. Its preloader checks the optional text path, and the atlas loader then resolves the texture by hash. Both desktop captures verified the rendered sprite after that message.

The matrix covers Defold's public targets. Proprietary console builds require their corresponding SDKs. Use Bob's `--settings tests/smoke.project` for the CPU pixel tests and `--settings tests/texture.project` for texture creation, update, cancellation and destination lifetime. Launch the resulting application. Native tests exit with status 0 on success. [Texture regression scene](tests/texture.collection) · [WebGL pixel and state checks](tests/web_texture.cjs) · [Chrome release integration runner](tests/texture_web.cjs)

## Rebuilding the libraries

The project includes the binaries needed by the example. For a rebuild, use Python 3.12+, CMake, Ninja, a host C/C++ toolchain and the target SDK. The script pins libavif 1.4.2, dav1d 1.5.4 and a libyuv revision. Intel targets use NASM. Run from the project root.

```sh
python3 tools/build_codecs.py --help
python3 tools/build_codecs.py --platform arm64-osx
python3 tools/build_codecs.py --platform wasm-web --emsdk "$EMSDK"
python3 tools/build_sidecar.py --emxx "$EMSDK/upstream/emscripten/em++"
```

Run `shasum -c tools/codecs.sha256` from the project root to verify the shipped binaries. The standalone WASM build reads its intermediate static archives from `build/sidecar-lib/`. The extension ZIP includes the finished decoder. Upstream license notices ship with the bundled codecs. The integration draws on the AVIF work in Domino Merge, Color 10×10 and Jigsaw Solitaire's Drop playable. [Codec notices](extension-avif/res/common/licenses/avif)
