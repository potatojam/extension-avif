# AVIF for Defold

<img src="docs/extension-avif-thumb.webp" alt="AVIF for Defold, with a mountain and sun inside the letter A" width="300" height="200">

A native extension for loading still AVIF images at runtime on macOS, Windows, Linux, iOS, Android and HTML5. Use `avif.load_texture()` to display an image on a GUI node or game-object sprite. Use `avif.decode()` when you need the pixels in Lua.

## Installation

To use this library in your Defold project, add the `extension-avif.zip` URL for the version you need to **Project → Dependencies** in `game.project`. Copy the URL from [Releases](https://github.com/potatojam/extension-avif/releases).

For **1.1.0**, use this dependency URL.

```text
https://github.com/potatojam/extension-avif/releases/download/1.1.0/extension-avif.zip
```

Save `game.project` and select **Project → Fetch Libraries**. The library includes the prebuilt decoders and exposes the global `avif` in your scripts. The extension has been tested with Defold 1.14.1.

## Lua API

Both loading functions take the encoded AVIF as a Lua string. For bundled images, add the file to **Project → Custom Resources** and read it with `sys.load_resource()`. For images downloaded with `http.request()`, pass `response.response` from a successful request. Each file can be up to 32 MiB, with up to 8,192 pixels per axis and 16,777,216 pixels in total.

A queued request returns an ID and calls `callback(self, result)` in the submitting script. A successful result contains `id`, `width`, `height`, `backend` and `decode_ms`. A decode or upload failure returns `id` and `error` in the callback. If the request cannot be queued, the function returns `nil, reason` immediately.

### `avif.load_texture(bytes, target, callback [, backend])`

Decodes and uploads an image to one of the destinations below. The callback receives the texture hash in `result.texture`, the upload source in `result.upload` and the time spent preparing and submitting the upload in `result.upload_ms`.

| Target | How to use it |
| --- | --- |
| `{ gui = name }` | Creates or updates a named dynamic texture in the calling GUI scene. Assign it to a node with `gui.set_texture()`. The scene owns the texture. Use `gui.delete_texture(name)` to release it early. |
| `{ resource = path }` | Updates a writable, single-mipmap 2D RGBA texture created with `resource.create_texture()`. Pass its path or path hash. For a sprite, assign an atlas that references the texture. Subsequent loads can reuse the same path. Release the atlas and texture with `resource.release()` when finished. |

This GUI script displays a bundled AVIF on a box node named `portrait`.

```lua
local function on_texture(self, result)
    if result.error then
        print(result.error)
        return
    end
    gui.set_texture(gui.get_node("portrait"), result.texture)
end

function init(self)
    local bytes = assert(sys.load_resource("/assets/portrait.avif"))
    assert(avif.load_texture(bytes, { gui = "portrait_texture" }, on_texture))
end
```

### `avif.decode(bytes, callback [, backend])`

Decodes into `result.buffer`, a Lua-owned Defold buffer. Its `rgba` stream stores four unsigned bytes per pixel with premultiplied alpha, starting at the bottom row. Given the encoded `bytes`, this reads the bottom-left pixel.

```lua
assert(avif.decode(bytes, function(self, result)
    if result.error then
        print(result.error)
        return
    end
    local rgba = buffer.get_stream(result.buffer, "rgba")
    print(rgba[1], rgba[2], rgba[3], rgba[4])
end))
```

### `avif.cancel(id)`

Cancels a pending texture load or pixel decode and suppresses its callback. Returns `true` if the request was pending. You can keep the request ID on `self` and cancel it in `final(self)`.

### `avif.new_gui_texture(name, result)`

Creates a named dynamic GUI texture from a successful `avif.decode()` result. Call it from a GUI script. It returns `true` on success or `false, gui_result_code` on failure.

## Platform behavior

On native platforms, libavif and dav1d decode on a worker thread. The software decoder supports 8-, 10- and 12-bit still images, including transparency, cropping, rotation and mirroring. Output is 8-bit RGBA. [Codec licenses](extension-avif/res/common/licenses/avif)

On HTML5, the extension tests browser AVIF support in the merged `index.html` while the Defold engine loads. If the probe fails, it starts downloading `avif/decoder.wasm` immediately. If the probe succeeds, the fallback is downloaded only if the browser later rejects an image. The engine can start while the fallback loads. Requests that need it wait until it is ready.

On WebGL, `avif.load_texture()` uploads the decoded browser image or the pixels in the fallback's memory directly to the texture, avoiding a canvas readback. Deploy the bundle's `avif/` directory alongside `index.html`, keep the merged `<head>` in custom templates, and serve the decoder as `application/wasm`.

The optional `backend` argument defaults to `"auto"`. For testing, use `"native"` on native platforms, or `"browser"` or `"sidecar"` (the downloadable decoder) on HTML5.

### Concurrent WebGL texture decoding

By default the extension decodes one image at a time. To let the browser
prepare up to three direct textures at once, add this setting to `game.project`.

```ini
[avif]
web_texture_concurrency = 3
```

The range is 1–4. The limit includes decoded images waiting to upload.
Uploads and Lua callbacks remain in submission order, at most one per engine
update. Larger values can use more temporary memory. Native decoding,
`avif.decode()` and the downloadable software decoder stay serial.

## Examples and benchmarks

The example project shows how to use both APIs with bundled and downloaded images. To try HTTP on desktop, run `python3 -m http.server 8000 --bind 127.0.0.1 --directory example/http/web` from the repository root. [GUI nodes](example/gallery.gui_script) · [Game-object sprites and atlas setup](example/landscape.script) · [HTTP requests](example/image_source.lua)

For decode time, texture upload time and peak memory (RSS) compared with Defold's `image` module, see the [macOS measurements](benchmark/mac_texture.md) and [HTML5 measurements](benchmark/web_texture.md). The [binary size comparison](benchmark/size.md) covers the native libraries and downloadable WASM.
