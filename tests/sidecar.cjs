// node tests/sidecar.cjs before.wasm after.wasm <AVIF files or fixture directories...>
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

async function openDecoder(bytes) {
    const { instance } = await WebAssembly.instantiate(bytes, { env: { emscripten_notify_memory_growth() {} } });
    const codec = instance.exports;
    codec._initialize();
    return function decode(input, errorSize = 192) {
        const header = 12;
        const scratch = codec.malloc(header + errorSize + 1 + input.length);
        assert(scratch);
        const error = scratch + header;
        const guard = error + errorSize;
        const src = guard + 1;
        let pixels = 0;
        try {
            new Uint8Array(codec.memory.buffer, error, errorSize + 1).fill(0xa6);
            new Uint8Array(codec.memory.buffer, src, input.length).set(input);
            const ok = codec.avif_decode_rgba(src, input.length, scratch, error, errorSize);
            assert.equal(new Uint8Array(codec.memory.buffer)[guard], 0xa6, 'error write exceeded its capacity');
            const [ptr, width, height] = new Uint32Array(codec.memory.buffer, scratch, 3);
            pixels = ptr;
            if (ok) {
                const rgba = new Uint8Array(codec.memory.buffer, pixels, width * height * 4);
                return { width, height, sha256: crypto.createHash('sha256').update(rgba).digest('hex') };
            }
            assert.deepEqual([pixels, width, height], [0, 0, 0]);
            if (!errorSize) return { error: '' };
            const message = new Uint8Array(codec.memory.buffer, error, errorSize);
            const end = message.indexOf(0);
            assert.notEqual(end, -1, 'unterminated error');
            return { error: new TextDecoder().decode(message.subarray(0, end)) };
        } finally {
            codec.free(pixels);
            codec.free(scratch);
        }
    };
}

function* inputs(location) {
    if (!fs.statSync(location).isDirectory()) {
        yield location;
        return;
    }
    for (const entry of fs.readdirSync(location, { withFileTypes: true })) {
        const file = path.join(location, entry.name);
        if (entry.isDirectory()) yield* inputs(file);
        else if (entry.isFile() && entry.name.endsWith('.avif')) yield file;
    }
}

async function main() {
    const [before, after, ...locations] = process.argv.slice(2);
    assert(locations.length, 'Pass a reference WASM, a candidate WASM and at least one AVIF file or directory');
    const [reference, candidate] = await Promise.all([before, after].map(file => openDecoder(fs.readFileSync(file))));
    let accepted = 0, rejected = 0;
    for (const location of locations) {
        for (const file of inputs(location)) {
            const bytes = fs.readFileSync(file);
            const expected = reference(bytes);
            assert.deepEqual(candidate(bytes), expected, file);
            if ('error' in expected) rejected++;
            else accepted++;
        }
    }
    assert(accepted > 0, 'No accepted AVIF files');
    const gallery = fs.readFileSync(path.join(__dirname, '../example/assets/ridgeline.avif'));
    for (const bytes of [Buffer.alloc(0), Buffer.from('not an AVIF'), gallery.subarray(0, 48)]) {
        const full = reference(bytes);
        assert(full.error);
        for (const size of [0, 1, 2, 8, 32, 192]) {
            assert.deepEqual(candidate(bytes, size), { error: full.error.slice(0, Math.max(0, size - 1)) });
        }
    }
    console.log(`${accepted} RGBA hashes and ${rejected} errors match. Bounded error writes passed.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
