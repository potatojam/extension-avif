#!/usr/bin/env node
// Run the browser and downloadable decoder in a release bundle built with benchmark.project.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { parseArgs } = require('node:util');
const { rejectBrowserAvif } = require('./web_reject_avif.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const { values } = parseArgs({ options: {
    default: { type: 'string' }, baseline: { type: 'string' },
    rounds: { type: 'string', default: '5' }, warm: { type: 'string', default: '10' },
    output: { type: 'string' }, channel: { type: 'string', default: 'chrome' },
    network: { type: 'boolean', default: false }
}});
if (!values.default) {
    throw Error('Usage: node benchmark/run.cjs --default DEFAULT_BUNDLE_DIR [--output results.json]');
}
const rounds = Number(values.rounds), warm = Number(values.warm);
assert(Number.isInteger(rounds) && rounds >= 1 && Number.isInteger(warm) && warm >= 1);

const sidecarPath = '/avif/decoder.wasm';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json',
    '.wasm': 'application/wasm', '.png': 'image/png', '.css': 'text/css' };

function sha256(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function serveBundle(dir) {
    const root = path.resolve(dir);
    await fs.access(path.join(root, 'index.html'));
    const state = { pixels: null, sidecarRequests: 0, gzip: false };
    const compressed = new Map();
    if (values.network) {
        const files = (await fs.readdir(root)).filter(n => n.endsWith('.js') || n.endsWith('.wasm'));
        for (const name of files.concat(sidecarPath.slice(1))) {
            const file = path.join(root, name);
            try { compressed.set(file, zlib.gzipSync(await fs.readFile(file), { level: 9 })); }
            catch (e) { if (e.code !== 'ENOENT') throw e; }
        }
    }
    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://localhost');
            if (req.method === 'POST' && url.pathname === '/benchmark-pixels') {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                state.pixels = Buffer.concat(chunks);
                res.writeHead(200).end('ok');
                return;
            }
            const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
            const file = path.resolve(root, '.' + name);
            assert(file.startsWith(root + path.sep));
            const gzip = state.gzip && compressed.has(file);
            const bytes = gzip ? compressed.get(file) : await fs.readFile(file);
            if (name === sidecarPath) state.sidecarRequests++;
            res.writeHead(200, {
                'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
                'Content-Length': bytes.length, 'Cache-Control': 'no-store',
                ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
                'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'
            }).end(bytes);
        } catch {
            res.writeHead(404).end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    return { server, state, origin: 'http://127.0.0.1:' + server.address().port };
}

// Record Wasm linear-memory capacity. Keep weak references so the observation
// does not extend the lifetime of an idle fallback instance.
function observeHeaps() {
    const heaps = [];
    for (const name of ['instantiate', 'instantiateStreaming']) {
        const original = WebAssembly[name];
        if (!original) continue;
        WebAssembly[name] = async function(...args) {
            const result = await original.apply(WebAssembly, args);
            const instance = result.instance || result;
            const memory = Object.values(instance.exports).find(e => e instanceof WebAssembly.Memory);
            if (memory) heaps.push({
                role: instance.exports.avif_decode_rgba ? 'sidecar' : 'engine',
                memory: new WeakRef(memory), initial: memory.buffer.byteLength
            });
            return result;
        };
    }
    window.avifHeapSizes = () => heaps.map(({role, memory, initial}) => ({
        role, initial, after_decoding: memory.deref()?.buffer.byteLength ?? null
    }));
}

// Bob 1.14.1 passes an engine heap view to XMLHttpRequest.send. Browsers
// require an unshared ArrayBuffer for the verification POST on pthread builds.
function supportVerificationPost() {
    const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
    const uploads = new WeakSet();
    XMLHttpRequest.prototype.open = function(method, url, ...args) {
        if (method === 'POST' && new URL(url, location.href).pathname === '/benchmark-pixels') uploads.add(this);
        else uploads.delete(this);
        return open.call(this, method, url, ...args);
    };
    XMLHttpRequest.prototype.send = function(body) {
        if (uploads.has(this) && ArrayBuffer.isView(body) && typeof SharedArrayBuffer !== 'undefined' &&
            body.buffer instanceof SharedArrayBuffer) {
            body = new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
        }
        return send.call(this, body);
    };
}

async function run(browser, bundle, backend, expected, iterations, disableNative = false) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('console', msg => {
        if (/ERROR:SCRIPT|^Aborted|Uncaught/.test(msg.text())) errors.push(msg.text());
    });
    page.on('pageerror', err => errors.push(err.message));
    try {
        bundle.state.pixels = null;
        bundle.state.sidecarRequests = 0;
        await page.addInitScript(observeHeaps);
        await page.addInitScript(supportVerificationPost);
        if (disableNative) await page.addInitScript(rejectBrowserAvif, disableNative === 'artwork-only');
        if (bundle.state.gzip) {
            const cdp = await context.newCDPSession(page);
            await cdp.send('Network.enable');
            await cdp.send('Network.emulateNetworkConditions', {
                offline: false, latency: 40, downloadThroughput: 1250000, uploadThroughput: -1
            });
        }
        const params = new URLSearchParams({ backend, iterations: String(iterations) });
        await page.goto(bundle.origin + '/?' + params);
        await page.waitForFunction(() => window.avifBenchmarkSamples || window.avifBenchmarkError,
            null, { timeout: 90000 });
        const { samples, error, sidecarEntries, engineEntries, heaps } = await page.evaluate(() => {
            const files = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname.endsWith('.wasm'));
            const timing = r => ({ start_ms: r.startTime, finish_ms: r.responseEnd, duration_ms: r.duration,
                body_bytes: r.encodedBodySize });
            return { samples: window.avifBenchmarkSamples, error: window.avifBenchmarkError, heaps: window.avifHeapSizes(),
                sidecarEntries: files.filter(r => new URL(r.name).pathname === '/avif/decoder.wasm').map(timing),
                engineEntries: files.filter(r => new URL(r.name).pathname !== '/avif/decoder.wasm').map(timing) };
        });
        assert.ifError(error ? new Error(error) : null);
        assert.equal(errors.length, 0, errors.join('\n'));
        assert.equal(samples.length, iterations);
        for (const sample of samples) {
            assert.equal(sample.backend, expected);
            assert(Number.isFinite(sample.decode_ms) && sample.decode_ms >= 0);
            assert(Number.isFinite(sample.callback_ms) && sample.callback_ms >= 0);
            assert.equal(bundle.state.pixels?.length, sample.width * sample.height * 4);
        }
        assert.equal(bundle.state.sidecarRequests, expected === 'sidecar' ? 1 : 0);
        return { samples, pixels: bundle.state.pixels, sidecarEntries, engineEntries, requests: bundle.state.sidecarRequests, heaps };
    } catch (error) {
        throw new Error(backend + ' via ' + bundle.origin + ': ' + error.message + '\n' + errors.join('\n'), { cause: error });
    } finally { await context.close(); }
}

function pixelDifference(first, second) {
    assert.equal(first.length, second.length);
    let alphaMax = 0, rgbMax = 0, rgbSum = 0;
    for (let i = 0; i < first.length; i++) {
        const diff = Math.abs(first[i] - second[i]);
        if (i % 4 === 3) alphaMax = Math.max(alphaMax, diff);
        else { rgbSum += diff; rgbMax = Math.max(rgbMax, diff); }
    }
    return { alpha_max: alphaMax, rgb_max: rgbMax, rgb_mean: rgbSum / (first.length * 0.75) };
}

// Independent libheif reference points in top-down source coordinates.
// The public buffer uses bottom-up rows and premultiplied color channels.
function checkFixture(bytes, width, height) {
    assert.equal(width, 768);
    assert.equal(height, 576);
    const points = [
        [0, 0, [0, 0, 0, 0]], [191, 133, [255, 226, 165, 255]],
        [110, 531, [16, 57, 71, 255]], [382, 470, [61, 151, 152, 255]],
        [3, 290, [80, 75, 63, 84]]
    ];
    for (const [x, y, expected] of points) {
        const offset = ((height - 1 - y) * width + x) * 4;
        const actual = [...bytes.subarray(offset, offset + 4)];
        assert(actual.every((n, i) => Math.abs(n - expected[i]) <= 4),
            'Pixel at (' + x + ', ' + y + ') was ' + actual + ', expected ' + expected);
    }
}

async function moduleSizes(dir) {
    const names = (await fs.readdir(dir)).filter(n =>
        n === 'index.html' || n.endsWith('.wasm') || n.endsWith('.js')).sort();
    const sidecar = sidecarPath.slice(1);
    try { await fs.access(path.join(dir, sidecar)); names.push(sidecar); } catch {}
    const result = {};
    for (const name of names) {
        const data = await fs.readFile(path.join(dir, name));
        result[name] = { sha256: sha256(data), raw: data.length, gzip9: zlib.gzipSync(data, { level: 9 }).length,
            brotli11: zlib.brotliCompressSync(data, { params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 11
            }}).length };
    }
    return result;
}

function percentile(data, fraction) {
    const sorted = [...data].sort((a, b) => a - b);
    const index = (sorted.length - 1) * fraction;
    return +(sorted[Math.floor(index)] + (sorted[Math.ceil(index)] - sorted[Math.floor(index)]) *
        (index % 1)).toFixed(3);
}

async function main() {
    const defaultBundle = await serveBundle(values.default);
    let browser;
    try {
        browser = await chromium.launch({ channel: values.channel, headless: true,
            args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
        const result = { browser: browser.version(), os: os.platform() + ' ' + os.release(),
            cpu: os.cpus()[0].model, rounds, warm_per_round: warm,
            fixture_sha256: sha256(await fs.readFile(path.join(__dirname, '../example/assets/ridgeline.avif'))),
            sizes: { default: await moduleSizes(values.default) },
            default_auto: {}, runs: [], timings: {}, pixels: {} };
        if (values.baseline) result.sizes.unextended = await moduleSizes(values.baseline);
        const outputs = {};
        for (const [expected, disabled] of [['browser', false], ['sidecar', true]]) {
            const data = await run(browser, defaultBundle, 'auto', expected, 3, disabled);
            checkFixture(data.pixels, data.samples[0].width, data.samples[0].height);
            result.default_auto[expected] = { requests: data.requests, samples: data.samples,
                sidecar_fetch: data.sidecarEntries, heaps: data.heaps, rgba_sha256: sha256(data.pixels) };
            outputs[expected] = data.pixels;
        }
        const rejected = await run(browser, defaultBundle, 'auto', 'sidecar', 3, 'artwork-only');
        assert(rejected.pixels.equals(outputs.sidecar));
        result.default_auto.rejected_artwork = { requests: rejected.requests, samples: rejected.samples };
        const modes = ['browser', 'sidecar'];
        for (let round = 0; round < rounds; round++) {
            for (let offset = 0; offset < modes.length; offset++) {
                const mode = modes[(round + offset) % modes.length];
                const data = await run(browser, defaultBundle, 'auto', mode, 1 + warm, mode === 'sidecar');
                if (outputs[mode]) assert(data.pixels.equals(outputs[mode]), 'Unstable pixels: ' + mode);
                else outputs[mode] = data.pixels;
                result.runs.push({ round: round + 1, mode, sidecar_requests: data.requests,
                    sidecar_fetch: data.sidecarEntries, heaps: data.heaps, samples: data.samples });
                process.stderr.write('Round ' + (round + 1) + ': ' + mode + '\n');
            }
        }
        result.pixels.browser_vs_sidecar = pixelDifference(outputs.browser, outputs.sidecar);
        // The two AVIF implementations may round YUV conversion differently.
        assert(result.pixels.browser_vs_sidecar.alpha_max <= 1, 'Browser alpha differs');
        assert(result.pixels.browser_vs_sidecar.rgb_mean < 3, 'Browser color or orientation differs');
        for (const mode of modes) {
            const runs = result.runs.filter(r => r.mode === mode);
            result.timings[mode] = {};
            for (const [label, samples] of [['first', runs.map(r => r.samples[0])],
                ['warm', runs.flatMap(r => r.samples.slice(1))]]) {
                result.timings[mode][label] = {};
                for (const key of ['decode_ms', 'callback_ms']) {
                    const data = samples.map(s => s[key]);
                    result.timings[mode][label][key] = {
                        median: percentile(data, 0.5), p95: percentile(data, 0.95)
                    };
                }
            }
        }
        if (values.network) {
            result.network = { megabits_per_second: 10, latency_ms: 40, content_encoding: 'gzip', runs: [] };
            defaultBundle.state.gzip = true;
            for (let round = 0; round < 3; round++) {
                for (let i = 0; i < modes.length; i++) {
                    const mode = modes[(round + i) % modes.length];
                    const trial = await run(browser, defaultBundle, 'auto', mode, 1, mode === 'sidecar');
                    result.network.runs.push({ round: round + 1, mode, first: trial.samples[0],
                        sidecar_fetch: trial.sidecarEntries, engine_fetch: trial.engineEntries, requests: trial.requests });
                    assert(Number.isFinite(trial.samples[0].ready_ms), 'Rebuild with the current benchmark collection');
                }
            }
        }
        if (values.output) await fs.writeFile(values.output, JSON.stringify(result, null, 2) + '\n');
        console.log(JSON.stringify({ timings: result.timings, pixels: result.pixels, sizes: result.sizes }, null, 2));
    } finally {
        if (browser) await browser.close();
        defaultBundle.server.close();
    }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
