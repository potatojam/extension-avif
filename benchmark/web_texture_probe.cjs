// Playwright init script for pixel verification and the separate GPU-synchronized timing run.
// The standard submission-latency and RSS runs use Chrome’s unmodified WebGL methods.
function installTextureProbe() {
    const width = 768, height = 576;
    const uploads = { bitmap: 0, image: 0, buffer: 0 };
    const seenTextures = new WeakSet();
    let textureCount = 0;
    let last;

    function observe(gl, method, args) {
        if (gl.canvas.id !== 'canvas' || args[0] !== gl.TEXTURE_2D || args[1] !== 0) return;
        const sub = method === 'texSubImage2D';
        const sized = args.length >= 9;
        const source = sized ? args[8] : args[sub ? 6 : 5];
        if (!source) return; // Storage allocation without pixels.
        const w = sized ? args[sub ? 4 : 3] : source.naturalWidth || source.width;
        const h = sized ? args[sub ? 5 : 4] : source.naturalHeight || source.height;
        if (w !== width || h !== height) return;
        let kind;
        if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) kind = 'bitmap';
        else if (source instanceof HTMLImageElement) kind = 'image';
        else if (ArrayBuffer.isView(source)) kind = 'buffer';
        else return;
        uploads[kind]++;
        const texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
        if (!texture) return;
        if (!seenTextures.has(texture)) {
            seenTextures.add(texture);
            textureCount++;
        }
        last = { gl, texture, source: kind };
    }

    for (const type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
        if (!type) continue;
        for (const method of ['texImage2D', 'texSubImage2D']) {
            const original = type.prototype[method];
            type.prototype[method] = function(...args) {
                const result = original.apply(this, args);
                observe(this, method, args);
                return result;
            };
        }
    }

    function readTexture(w, h, bytes) {
        if (!last || !last.gl.isTexture(last.texture)) throw Error('Expected a live 768 × 576 texture');
        const { gl, texture } = last;
        const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        const target = webgl2 ? gl.READ_FRAMEBUFFER : gl.FRAMEBUFFER;
        const previous = gl.getParameter(webgl2 ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
        const packKeys = [gl.PACK_ALIGNMENT];
        if (webgl2) packKeys.push(gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS);
        const packValues = packKeys.map(key => gl.getParameter(key));
        const packBuffer = webgl2 && gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
        const framebuffer = gl.createFramebuffer();
        try {
            gl.bindFramebuffer(target, framebuffer);
            gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            if (gl.checkFramebufferStatus(target) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Texture is unreadable');
            if (webgl2) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            for (const key of packKeys) gl.pixelStorei(key, key === gl.PACK_ALIGNMENT ? 1 : 0);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        } finally {
            packKeys.forEach((key, index) => gl.pixelStorei(key, packValues[index]));
            if (webgl2) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, packBuffer);
            gl.bindFramebuffer(target, previous);
            gl.deleteFramebuffer(framebuffer);
        }
    }

    const pixel = new Uint8Array(4);
    window.avifTextureProbe = {
        sync() {
            readTexture(1, 1, pixel);
            return true;
        },
        async read() {
            const bytes = new Uint8Array(width * height * 4);
            readTexture(width, height, bytes);
            const { source } = last;
            // Same top-origin reference points as compare/run.lua. readPixels uses a bottom origin.
            const points = [[0, 0], [195, 130], [100, 500], [400, 500], [63, 3]];
            const probes = points.map(([x, y]) => {
                const start = ((height - 1 - y) * width + x) * 4;
                return Array.from(bytes.subarray(start, start + 4));
            });
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            const sha256 = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
            return { width, height, sha256, probes, source, textures: textureCount, uploads: {...uploads} };
        }
    };
}

module.exports = { installTextureProbe };
