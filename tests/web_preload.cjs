// Verify the merged head and the Emscripten library share one optional decoder.
// Run with Node 18+ from any directory.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
    const root = path.join(__dirname, '../extension-avif');
    const template = await fs.readFile(path.join(root, 'manifests/web/engine_template.html'), 'utf8');
    const probe = template.match(/<script id="defold-avif-detect">([\s\S]+?)<\/script>/)[1];
    const library = await fs.readFile(path.join(root, 'lib/web/library_avif.js'), 'utf8');
    const binary = await fs.readFile(path.join(root, 'res/web/avif/decoder.wasm'));

    async function run({ supported, withTemplate = true, retry = false, genericMime = false }) {
        const expectPreload = withTemplate && !supported;
        let requests = 0, releaseDownload;
        const gate = new Promise(resolve => { releaseDownload = resolve; });
        const context = vm.createContext({
            Blob, URL, WebAssembly, atob, clearTimeout, setTimeout, TextDecoder,
            createImageBitmap: async () => {
                if (!supported) throw new Error('Unsupported AVIF');
                return { width: 2, height: 2, close() {} };
            },
            Image: class { set src(url) { queueMicrotask(() => this.onerror()); } },
            fetch: async url => {
                assert.equal(url, 'avif/decoder.wasm');
                const attempt = ++requests;
                await gate;
                if (retry && attempt === 1) return new Response(null, {status: 503});
                return new Response(binary, {headers: {'Content-Type': genericMime ? 'application/octet-stream' : 'application/wasm'}});
            },
            addToLibrary: lib => { context.AvifWeb = lib.$AvifWeb; },
        });
        context.self = context.window = context;
        if (withTemplate) vm.runInContext(probe, context);
        vm.runInContext(library, context);
        if (withTemplate) {
            assert.equal(await context.DefoldAvifSupport, supported ? 'bitmap' : null);
            assert.equal(requests, expectPreload ? 1 : 0);
            assert.equal(context.AvifWeb.instance, null);
        }
        if (genericMime) {
            releaseDownload();
            assert(await context.DefoldAvifPreload instanceof WebAssembly.Module);
            assert.equal(context.AvifWeb.instance, null);
        }

        // A direct fallback request can arrive while a speculative download is in flight.
        // This is also the on-demand path when a supported browser rejects an individual file.
        const first = context.AvifWeb.getInstance();
        const second = context.AvifWeb.getInstance();
        assert.equal(first, second);
        releaseDownload();
        const exports = await first;
        assert.equal(typeof exports.avif_decode_rgba, 'function');
        assert.equal(requests, retry ? 2 : 1);
        if (withTemplate && expectPreload && !retry) {
            assert.equal(await context.AvifWeb.compiled, await context.DefoldAvifPreload);
        }
    }

    await run({ supported: true });
    await run({ supported: false });
    await run({ supported: false, retry: true });
    await run({ supported: false, genericMime: true });
    await run({ supported: false, withTemplate: false });
    console.log('AVIF probe, shared preload, retry and custom-template fallback passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
