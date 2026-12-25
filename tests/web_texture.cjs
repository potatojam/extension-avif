// Uses installed Chrome by default. Set PLAYWRIGHT_BROWSER=firefox or webkit
// to use the corresponding Playwright browser installation.
const fs = require('node:fs/promises');
const path = require('node:path');
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function checkUpload({ version, source, method }) {
    function check(condition, message) {
        if (!condition) throw new Error(message);
    }
    const bytes = Uint8Array.from(atob(source), c => c.charCodeAt(0));
    const mode = method === 'wasm' ? 2 : 1;
    self.DefoldAvifSupport = Promise.resolve(method === 'wasm' ? null : method);
    let active = 1;
    const input = new Uint8Array(1 + bytes.length);
    input.set(bytes, 1);
    self.HEAPU8 = input;
    self.stringToNewUTF8 = value => value;
    self._free = () => {};
    let w, h;
    self.Module = {
        _avif_web_input: id => Number(id === active),
        _avif_web_allocate(id, width, height) {
            check(id === active, 'CPU allocation for a stale request');
            w = width;
            h = height;
            self.HEAPU8 = new Uint8Array(input.length + w * h * 4);
            self.HEAPU8.set(input);
            return input.length;
        },
    };
    function decode(forTexture) {
        return new Promise((resolve, reject) => {
            Module._avif_web_error = (id, message) => reject(new Error(String(message)));
            Module._avif_web_finish = (id, backend) => {
                if (forTexture || id !== active || backend !== mode) reject(new Error('Unexpected buffer completion'));
                else resolve();
            };
            Module._avif_web_texture_ready = (id, backend, width, height) => {
                if (!forTexture || id !== active || backend !== mode || width !== w || height !== h) {
                    reject(new Error('Unexpected prepared texture'));
                } else resolve();
            };
            AvifLibrary.avif_web_decode(active, bytes.length, mode, Number(forTexture));
        });
    }
    // The existing buffer API is the pixel oracle, including each backend's color conversion.
    await decode(false);
    const expected = HEAPU8.slice(input.length);
    check(expected.some((v, i) => i % 4 === 3 && v > 0 && v < 255), 'Fixture lacks translucent pixels');
    self.HEAPU8 = input;
    Module._avif_web_allocate = () => { throw new Error('Texture attempted a CPU pixel allocation'); };

    const gl = document.createElement('canvas').getContext(version === 2 ? 'webgl2' : 'webgl');
    check(gl, 'WebGL context unavailable');
    const createElement = document.createElement.bind(document);
    document.createElement = function(name, ...args) {
        check(name !== 'canvas', 'Texture attempted a canvas allocation');
        return createElement(name, ...args);
    };
    const rgb = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, rgb);
    gl.texImage2D(gl.TEXTURE_2D, 0, version === 1 ? gl.RGB : gl.RGB8, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
    const target = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    check(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'Incomplete framebuffer');
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 8);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, method !== 'image');
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, method !== 'image');
    if ('unpackColorSpace' in gl) gl.unpackColorSpace = 'display-p3';
    const unpackColorSpace = gl.unpackColorSpace;
    const observed = [gl.FRAMEBUFFER_BINDING, gl.ACTIVE_TEXTURE, gl.TEXTURE_BINDING_2D, gl.UNPACK_ALIGNMENT,
        gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL];
    if (version === 2) {
        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, gl.createBuffer());
        gl.bufferData(gl.PIXEL_UNPACK_BUFFER, 8, gl.STATIC_DRAW);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 10);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 2);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 1);
        observed.push(gl.PIXEL_UNPACK_BUFFER_BINDING, gl.UNPACK_ROW_LENGTH, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS);
    }
    const previous = observed.map(k => gl.getParameter(k));
    check(gl.getError() === gl.NO_ERROR, 'Invalid setup state');
    const forwarded = [];
    self.GL = {currentContext: {version, GLctx: gl}, textures: [null, target, rgb],
        recordError: code => forwarded.push(code)};
    active++;
    await decode(true);
    const rgbResult = AvifLibrary.avif_web_upload_texture(active, 2);
    check(rgbResult === -1, 'Expected a retry on RGB target, got ' + rgbResult);
    observed.forEach((v, i) => check(gl.getParameter(v) === previous[i], 'Changed GL state after RGB rejection ' + v));
    check(gl.getError() === gl.NO_ERROR, 'RGB error leaked');
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rgb, 0);
    check(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'Incomplete RGB framebuffer');
    const output = new Uint8Array(expected.length);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, output);
    check(gl.getError() === gl.NO_ERROR, 'RGB target readback failed');
    check(output.every((v, i) => v === (i % 4 === 3 ? 255 : 0)), 'Incompatible RGB target was modified');
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.enable(0xffffffff); // Unrelated driver error that Emscripten must still report later.
    check(AvifLibrary.avif_web_upload_texture(active, 1) === 1, 'Direct upload failed');
    check(forwarded.length === 1 && forwarded[0] === gl.INVALID_ENUM, 'Lost or misattributed preexisting GL error');
    observed.forEach((v, i) => check(gl.getParameter(v) === previous[i], 'Changed GL state ' + v));
    check(gl.unpackColorSpace === unpackColorSpace, 'Changed unpackColorSpace');
    check(gl.getError() === gl.NO_ERROR, 'GL error after upload');
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, output);
    check(gl.getError() === gl.NO_ERROR, 'GL error on readback');
    let rgbMax = 0, alphaMax = 0;
    for (let i = 0; i < output.length; i++) {
        const diff = Math.abs(output[i] - expected[i]);
        if (i % 4 === 3) alphaMax = Math.max(alphaMax, diff);
        else rgbMax = Math.max(rgbMax, diff);
    }
    check(rgbMax <= 1 && alphaMax === 0, 'Texture differs: RGB ' + rgbMax + ', alpha ' + alphaMax);
    check(!AvifLibrary.avif_web_upload_texture(active, 1), 'Uploaded the same image twice');

    active++;
    await decode(true);
    AvifLibrary.avif_web_discard_texture(active);
    check(!AvifLibrary.avif_web_upload_texture(active, 1), 'Discarded image was uploaded');
    const stale = active++;
    await decode(true);
    AvifLibrary.avif_web_discard_texture(stale);
    check(AvifLibrary.avif_web_upload_texture(active, 1) === 1, 'Stale discard dropped current image');

    active++;
    await decode(true);
    check(!AvifLibrary.avif_web_upload_texture(active, 0), 'Uploaded into a missing GPU texture');
    check(!AvifLibrary.avif_web_upload_texture(active, 1), 'Failed upload retained its decoded image');

    if (method !== 'wasm') {
        // Hold one real browser decode across cancellation; the next request can finish first.
        const bitmap = AvifWeb.bitmap;
        let captured, resume;
        const firstImage = new Promise(resolve => { captured = resolve; });
        const gate = new Promise(resolve => { resume = resolve; });
        AvifWeb.bitmap = async (...args) => {
            const image = await bitmap(...args);
            captured(image);
            await gate;
            return image;
        };
        AvifLibrary.avif_web_decode(++active, bytes.length, mode, 1);
        const staleImage = await firstImage;
        AvifWeb.bitmap = bitmap;
        AvifLibrary.avif_web_discard_texture(active++);
        await decode(true);
        resume();
        await new Promise(resolve => setTimeout(resolve, 0));
        if (method === 'bitmap') check(staleImage.width === 0, 'Canceled decode leaked its ImageBitmap');
        check(AvifLibrary.avif_web_upload_texture(active, 1) === 1, 'Canceled decode replaced current image');
    }
    // Three decoded textures can coexist while only the head uploads.
    // Cancel the middle one and verify that the two siblings are independent.
    const ids = [active + 1, active + 2, active + 3];
    const pending = new Set(ids);
    Module._avif_web_input = id => Number(pending.has(id));
    await new Promise((resolve, reject) => {
        Module._avif_web_error = (id, message) => reject(new Error(String(message)));
        Module._avif_web_finish = () => reject(new Error('Lost a pending direct texture'));
        Module._avif_web_texture_ready = (id, backend, width, height) => {
            if (!pending.delete(id) || backend !== mode || width !== w || height !== h) {
                reject(new Error('Incorrect concurrent texture completion'));
            } else if (!pending.size) resolve();
        };
        for (const id of ids) AvifLibrary.avif_web_decode(id, bytes.length, mode, 1);
    });
    AvifLibrary.avif_web_discard_texture(ids[1]);
    check(AvifLibrary.avif_web_upload_texture(ids[0], 1) === 1, 'First concurrent texture lost');
    check(!AvifLibrary.avif_web_upload_texture(ids[1], 1), 'Discarded concurrent texture survived');
    check(AvifLibrary.avif_web_upload_texture(ids[2], 1) === 1, 'Last concurrent texture lost');
    check(!Object.keys(AvifWeb.textures).length, 'Retained a completed texture');
    return {rgbMax, alphaMax};
}

async function main() {
    const project = path.resolve(__dirname, '..');
    const source = (await fs.readFile(path.join(project, 'example/assets/ridgeline.avif'))).toString('base64');
    const decoder = await fs.readFile(path.join(project, 'extension-avif/res/web/avif/decoder.wasm'));
    const engine = process.env.PLAYWRIGHT_BROWSER || 'chromium';
    const options = engine === 'chromium' ? {channel: 'chrome'} : {};
    const browser = await playwright[engine].launch(options);
    try {
        for (const version of [1, 2]) {
            for (const method of ['bitmap', 'image', 'wasm']) {
                const page = await browser.newPage();
                await page.route('http://avif.test/', route => route.fulfill({contentType: 'text/html', body: '<!doctype html>'}));
                let requests = 0;
                await page.route('http://avif.test/avif/decoder.wasm', route => {
                    requests++;
                    return route.fulfill({contentType: 'application/wasm', body: decoder});
                });
                await page.goto('http://avif.test/');
                await page.evaluate(() => { self.addToLibrary = lib => { self.AvifWeb = lib.$AvifWeb; }; });
                await page.addScriptTag({path: path.join(project, 'extension-avif/lib/web/library_avif.js')});
                const result = await page.evaluate(checkUpload, {version, method, source});
                if (requests !== Number(method === 'wasm')) throw new Error('Unexpected decoder download count ' + requests);
                console.log('WebGL', version, method, 'maximum RGB delta', result.rgbMax, 'alpha delta', result.alphaMax);
                await page.close();
            }
        }
    } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
