var AvifLibrary = {
    $AvifWeb: {
        compiled: null,
        instance: null,
        idleTimer: 0,
        textures: {},

        bitmap: async function(blob, method, forTexture) {
            if (method === 'bitmap') {
                if (!forTexture) return createImageBitmap(blob);
                // WebGL ignores its flip and premultiply unpack flags for ImageBitmap.
                return createImageBitmap(blob, {'imageOrientation': 'flipY', 'premultiplyAlpha': 'premultiply'});
            }
            const image = new Image();
            const url = URL.createObjectURL(blob);
            try {
                await new Promise(function(resolve, reject) {
                    image.onload = resolve;
                    image.onerror = function() { reject(new Error('Browser AVIF decoding failed')); };
                    image.src = url;
                });
                return image;
            } finally {
                URL.revokeObjectURL(url);
            }
        },

        browser: async function(id, pointer, size, method, forTexture) {
            let input = HEAPU8.subarray(pointer, pointer + size);
            // Blob copies the bytes. On pthread builds the source must first
            // be moved to an unshared ArrayBuffer.
            if (!(input.buffer instanceof ArrayBuffer)) input = input.slice();
            const blob = new Blob([input], {type: 'image/avif'});
            let image;
            try {
                image = await AvifWeb.bitmap(blob, method, forTexture);
            } catch (error) {
                if (!forTexture || method !== 'bitmap' || !Module['_avif_web_input'](id)) throw error;
                // Some implementations support the <img> decoder but reject bitmap options.
                method = 'image';
                image = await AvifWeb.bitmap(blob, method, true);
            }
            let canvas;
            try {
                if (!Module['_avif_web_input'](id)) return;
                const width = image.width, height = image.height;
                if (!width || !height || width > 8192 || height > 8192 || width * height > 16777216) {
                    throw new Error('AVIF dimensions exceed the decoder limits');
                }
                if (forTexture) {
                    AvifWeb.textures[id] = {width: width, height: height, source: image, method: method};
                    image = null; // The pending texture owns the bitmap until upload or cancellation.
                    return;
                }
                canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d', {willReadFrequently: true, colorSpace: 'srgb'});
                if (!ctx) throw new Error('Canvas 2D context unavailable');
                ctx.setTransform(1, 0, 0, -1, 0, height);
                ctx.drawImage(image, 0, 0);
                const pixels = ctx.getImageData(0, 0, width, height).data;
                // Canvas readback returns straight alpha. Defold expects premultiplied RGBA.
                for (let i = 0; i < pixels.length; i += 4) {
                    const alpha = pixels[i + 3];
                    if (alpha !== 255) {
                        pixels[i] = Math.round(pixels[i] * alpha / 255);
                        pixels[i + 1] = Math.round(pixels[i + 1] * alpha / 255);
                        pixels[i + 2] = Math.round(pixels[i + 2] * alpha / 255);
                    }
                }
                const destination = Module['_avif_web_allocate'](id, width, height);
                if (!destination) throw new Error('Unable to allocate Defold pixel buffer');
                HEAPU8.set(pixels, destination);
            } finally {
                if (image && image.close) image.close();
                if (canvas) canvas.width = canvas.height = 0;
            }
        },

        discardTexture: function(id) {
            const texture = AvifWeb.textures[id];
            if (!texture) return;
            delete AvifWeb.textures[id];
            if (texture.codec) texture.codec.free(texture.pixels);
            else if (texture.source.close) texture.source.close();
        },

        uploadTexture: function(id, textureName) {
            const texture = AvifWeb.textures[id];
            if (!texture) return 0;
            let retry = false;
            try {
                const context = GL.currentContext;
                const gl = context && context.GLctx;
                const target = GL.textures[textureName];
                if (!target || !gl || gl.isContextLost()) return 0;
                // Keep errors from earlier engine commands visible to glGetError,
                // without attributing them to the upload below.
                for (let error; (error = gl.getError()) !== gl.NO_ERROR;) {
                    GL.recordError(error);
                    if (error === gl.CONTEXT_LOST_WEBGL) return 0;
                }
                const binding = gl.getParameter(gl.TEXTURE_BINDING_2D);
                const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT);
                const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
                const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
                const conversion = gl.getParameter(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL);
                const space = gl['unpackColorSpace'];
                const unpack = context.version >= 2 ? [
                    gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING), gl.getParameter(gl.UNPACK_ROW_LENGTH),
                    gl.getParameter(gl.UNPACK_SKIP_PIXELS), gl.getParameter(gl.UNPACK_SKIP_ROWS)
                ] : null;
                try {
                    if (unpack) {
                        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
                        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
                        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
                        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
                    }
                    gl.bindTexture(gl.TEXTURE_2D, target);
                    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
                    // ImageBitmap and the software decoder already deliver the target
                    // row order and premultiplication. HTMLImageElement uses WebGL unpack.
                    const htmlImage = texture.method === 'image';
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, htmlImage);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, htmlImage);
                    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
                    if (space && space !== 'srgb') gl['unpackColorSpace'] = 'srgb';
                    if (texture.codec) {
                        // Take a fresh WASM view in case the secondary heap grew.
                        const bytes = new Uint8Array(texture.codec.memory.buffer, texture.pixels,
                            texture.width * texture.height * 4);
                        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texture.width, texture.height,
                            gl.RGBA, gl.UNSIGNED_BYTE, bytes);
                    } else {
                        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, texture.source);
                    }
                    const error = gl.getError();
                    // An existing texture may have RGB or compressed storage.
                    // Let the caller retry on a new RGBA texture with the same pixels.
                    retry = error === gl.INVALID_OPERATION;
                    return retry ? -1 : Number(error === gl.NO_ERROR);
                } finally {
                    gl.bindTexture(gl.TEXTURE_2D, binding);
                    gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
                    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, conversion);
                    if (space && space !== 'srgb') gl['unpackColorSpace'] = space;
                    if (unpack) {
                        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, unpack[0]);
                        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, unpack[1]);
                        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, unpack[2]);
                        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, unpack[3]);
                    }
                }
            } catch (_) {
                retry = false;
                return 0;
            } finally {
                if (!retry) AvifWeb.discardTexture(id);
            }
        },

        compile: async function() {
            // A forced fallback can reach here while the page is still probing.
            // Reuse its speculative compile, or retry a failed preload on demand.
            await self['DefoldAvifSupport'];
            const preload = await self['DefoldAvifPreload'];
            if (preload) return preload;
            const response = await fetch('avif/decoder.wasm');
            if (!response.ok) throw new Error('Could not fetch avif/decoder.wasm (HTTP ' + response.status + ')');
            const type = (response.headers.get('Content-Type') || '').split(';')[0].trim();
            if (WebAssembly.compileStreaming && type === 'application/wasm') {
                return WebAssembly.compileStreaming(response);
            }
            return WebAssembly.compile(await response.arrayBuffer());
        },

        getInstance: function() {
            clearTimeout(AvifWeb.idleTimer);
            if (!AvifWeb.compiled) {
                // A failed download can be retried on the next decode.
                AvifWeb.compiled = AvifWeb.compile().catch(function(error) {
                    AvifWeb.compiled = null;
                    throw error;
                });
            }
            if (!AvifWeb.instance) {
                AvifWeb.instance = AvifWeb.compiled.then(async function(module) {
                    // The standalone decoder has no DOM, filesystem or thread imports.
                    const instance = await WebAssembly.instantiate(module, {
                        env: {emscripten_notify_memory_growth: function() {}}
                    });
                    const exports = instance.exports;
                    exports._initialize();
                    return exports;
                }).catch(function(error) {
                    AvifWeb.instance = null;
                    throw error;
                });
            }
            return AvifWeb.instance;
        },

        sidecar: async function(id, size, forTexture) {
            const codec = await AvifWeb.getInstance();
            // After the await the decode runs synchronously. A texture request
            // owns its output in this heap until the subsequent upload or discard.
            const header = 12; // AvifImage is three little-endian wasm32 words
            const errorSize = 192;
            let pixels = 0, scratch = 0;
            try {
                // Lua pins the encoded string while the request is alive.
                // Recheck after the await and take views only when needed.
                const source = Module['_avif_web_input'](id);
                if (!source) return;
                scratch = codec.malloc(header + errorSize + size);
                if (!scratch) throw new Error('Unable to allocate AVIF input');
                const error = scratch + header, data = error + errorSize;
                new Uint8Array(codec.memory.buffer, data, size).set(HEAPU8.subarray(source, source + size));
                const ok = codec.avif_decode_rgba(data, size, scratch, error, errorSize);
                // malloc and decode may both grow memory. Always refresh views.
                if (!ok) {
                    const bytes = new Uint8Array(codec.memory.buffer, error, errorSize);
                    const end = bytes.indexOf(0);
                    throw new Error(new TextDecoder().decode(bytes.subarray(0, end < 0 ? errorSize : end)));
                }
                const image = new Uint32Array(codec.memory.buffer, scratch, 3);
                pixels = image[0];
                const width = image[1], height = image[2];
                if (forTexture) {
                    AvifWeb.textures[id] = {width: width, height: height, codec: codec, pixels: pixels};
                    pixels = 0; // Upload or cancellation frees the secondary heap output.
                    return;
                }
                const destination = Module['_avif_web_allocate'](id, width, height);
                if (!destination) throw new Error('Unable to allocate Defold pixel buffer');
                HEAPU8.set(new Uint8Array(codec.memory.buffer, pixels, width * height * 4), destination);
            } finally {
                codec.free(pixels);
                codec.free(scratch);
                clearTimeout(AvifWeb.idleTimer);
                // Wasm memory only grows. Keep the compiled module, but let the
                // browser reclaim the entire fallback heap after a decode burst.
                AvifWeb.idleTimer = setTimeout(function() { AvifWeb.instance = null; }, 1000);
            }
        },

        decode: async function(id, size, mode, forTexture) {
            if (mode !== 2) {
                const method = await self['DefoldAvifSupport'];
                const source = Module['_avif_web_input'](id);
                if (!source) return;
                if (method) {
                    try {
                        await AvifWeb.browser(id, source, size, method, forTexture);
                        return 1;
                    } catch (error) {
                        if (mode === 1) throw error;
                        // A browser can pass the probe yet reject another AVIF profile.
                    }
                } else if (mode === 1) {
                    throw new Error('Browser AVIF decoding unavailable');
                }
            }
            if (mode === 0 && forTexture && Module['_avif_web_defer_fallback'](id)) return;
            if (!Module['_avif_web_input'](id)) return;
            await AvifWeb.sidecar(id, size, forTexture);
            return 2;
        }
    },

    avif_web_decode__deps: ['$AvifWeb', '$stringToNewUTF8', 'free', '$GL'],
    avif_web_decode: function(id, size, mode, forTexture) {
        AvifWeb.decode(id, size, mode, forTexture).then(function(backend) {
            if (!backend || !Module['_avif_web_input'](id)) return;
            const texture = AvifWeb.textures[id];
            if (forTexture && texture) {
                Module['_avif_web_texture_ready'](id, backend, texture.width, texture.height);
            } else {
                Module['_avif_web_finish'](id, backend);
            }
        }, function(error) {
            if (!Module['_avif_web_input'](id)) return;
            const message = stringToNewUTF8(String(error.message || error));
            Module['_avif_web_error'](id, message);
            _free(message);
        });
    },
    avif_web_upload_texture__deps: ['$AvifWeb', '$GL'],
    avif_web_upload_texture: function(id, textureName) {
        return AvifWeb.uploadTexture(id, textureName);
    },
    avif_web_discard_texture__deps: ['$AvifWeb'],
    avif_web_discard_texture: function(id) {
        AvifWeb.discardTexture(id);
    }
};

addToLibrary(AvifLibrary);
