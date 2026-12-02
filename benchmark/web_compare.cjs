#!/usr/bin/env node
// Run the shared texture benchmark in a real Defold HTML5 release bundle.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const { serveBundle, textureBundleFiles } = require('./web_bundle_server.cjs');
const { parseArgs } = require('node:util');
const { rejectBrowserAvif } = require('./web_reject_avif.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const { values } = parseArgs({ options: {
    bundle: { type: 'string' }, output: { type: 'string' },
    rounds: { type: 'string', default: '5' }, warm: { type: 'string', default: '10' },
    channel: { type: 'string', default: 'chrome' }, 'texture-apis': { type: 'boolean' },
    'sync-gpu': { type: 'boolean' }
}});
if (!values.bundle || !values.output) {
    throw Error('Usage: node benchmark/web_compare.cjs --bundle WEB_BUNDLE_DIR --output RESULTS.json');
}
const rounds = Number(values.rounds), warm = Number(values.warm);
assert(Number.isInteger(rounds) && rounds >= 1 && Number.isInteger(warm) && warm >= 1);

const textureCases = [
    ['avif-browser', 'gui'], ['texture-browser', 'gui'], ['avif-sidecar', 'gui'], ['texture-sidecar', 'gui'],
    ['avif-browser', 'resource'], ['texture-browser', 'resource'], ['avif-sidecar', 'resource'], ['texture-sidecar', 'resource'],
    ['avif-browser', 'resource-reuse'], ['texture-browser', 'resource-reuse'],
    ['avif-sidecar', 'resource-reuse'], ['texture-sidecar', 'resource-reuse']
];
if (values['sync-gpu']) assert(values['texture-apis'], '--sync-gpu requires --texture-apis');
const cases = values['sync-gpu'] ? textureCases : values['texture-apis'] ? [...textureCases,
    ['png-load', 'gui'], ['jpeg-load', 'gui'], ['png-buffer', 'resource'], ['jpeg-buffer', 'resource']
] : [
    ['avif-browser', 'gui'], ['png-load', 'gui'], ['avif-sidecar', 'gui'],
    ['jpeg-load', 'gui'], ['avif-browser', 'resource'],
    ['png-buffer', 'resource'], ['avif-sidecar', 'resource'], ['jpeg-buffer', 'resource']
];
const metrics = values['sync-gpu'] ? ['gpu_complete_ms', 'total_ms']
    : values['texture-apis'] ? ['decode_ms', 'upload_ms', 'work_ms', 'total_ms']
    : ['decode_ms', 'ready_ms', 'upload_ms', 'total_ms'];
const sidecarPath = '/avif/decoder.wasm';

async function trial(browser, origin, codec, sink, verifyGpu = false) {
    const context = await browser.newContext();
    try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => {
            if (/ERROR:SCRIPT|^Aborted|Uncaught/.test(m.text())) errors.push(m.text());
        });
        if (codec.endsWith('-sidecar')) await page.addInitScript(rejectBrowserAvif, false);
        if (verifyGpu || values['sync-gpu']) {
            await page.addInitScript(require('./web_texture_probe.cjs').installTextureProbe);
        }
        const reuse = sink === 'resource-reuse';
        const iterations = verifyGpu ? (reuse ? 2 : 1) : warm + 1;
        const sceneSink = reuse ? 'resource' : sink;
        const params = new URLSearchParams({ codec, sink: sceneSink, iterations: String(iterations) });
        if (reuse) params.set('reuse', '1');
        if (values['texture-apis'] && codec.startsWith('avif-')) params.set('texture_compare', '1');
        if (values['sync-gpu'] && !verifyGpu) params.set('sync_gpu', '1');
        await page.goto(origin + '/?' + params);
        await page.waitForFunction(() => window.avifCompareResult || window.avifCompareError,
            null, { timeout: 30000 }).catch(error => {
                throw new Error(codec + '/' + sink + ' timed out. ' + errors.join('\n'), { cause: error });
            });
        const { result, error, transfers } = await page.evaluate(sidecar => ({
            result: window.avifCompareResult, error: window.avifCompareError,
            transfers: performance.getEntriesByType('resource').filter(
                r => new URL(r.name).pathname === sidecar).map(r => ({
                    bytes: r.encodedBodySize, duration_ms: r.duration
                }))
        }), sidecarPath);
        const renderer = await page.evaluate(() => {
            const canvas = document.getElementById('canvas');
            const gl = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl'));
            const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
            return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
        });
        assert.ifError(error ? new Error(error) : null);
        assert.deepEqual(errors, []);
        assert.equal(result.codec, codec);
        assert.equal(result.sink, sceneSink);
        assert.equal(Boolean(result.reuse), reuse);
        assert.equal(result.samples.length, iterations);
        assert.equal(result.width, 768);
        assert.equal(result.height, 576);
        if (codec.startsWith('texture-')) {
            assert.equal(result.upload, codec.endsWith('-sidecar') ? 'sidecar' : 'bitmap');
        }
        assert.equal(transfers.length, codec.endsWith('-sidecar') ? 1 : 0);
        if (verifyGpu) return await page.evaluate(() => window.avifTextureProbe.read());
        const samples = result.samples.map(sample => metrics.map(key => {
            assert(Number.isFinite(sample[key]) && sample[key] >= 0);
            return sample[key];
        }));
        return { codec, sink, renderer, encoded_bytes: result.encoded_bytes, channels: result.channels, upload: result.upload,
            pixels: result.pixels, sidecar_transfers: transfers, samples };
    } finally { await context.close(); }
}

function percentile(values, fraction) {
    const sorted = [...values].sort((a,b) => a-b);
    const index = fraction * (sorted.length - 1), low = Math.floor(index);
    return Number((sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low)).toFixed(3));
}

async function main() {
    const { server, origin } = await serveBundle(values.bundle);
    let browser;
    try {
        browser = await chromium.launch({ channel: values.channel, headless: true,
            args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
        const report = { browser: browser.version(), os: os.platform() + ' ' + os.release(),
            cpu: os.cpus()[0].model, rounds, warm_per_round: warm, metrics, summary: {}, runs: [] };
        if (values['texture-apis']) {
            Object.assign(report, await textureBundleFiles(values.bundle));
            report.gpu = {};
            for (const [codec, sink] of textureCases) {
                report.gpu[codec + '/' + sink] = await trial(browser, origin, codec, sink, true);
            }
            for (const backend of ['browser', 'sidecar']) {
                const expected = report.gpu['avif-' + backend + '/resource'].sha256;
                assert.equal(expected.length, 64);
                for (const api of ['avif', 'texture']) {
                    for (const sink of ['gui', 'resource', 'resource-reuse']) {
                        const gpu = report.gpu[api + '-' + backend + '/' + sink];
                        assert.equal(gpu.sha256, expected,
                            'GPU pixel mismatch for ' + api + '-' + backend + '/' + sink);
                        if (api === 'texture' && backend === 'browser') {
                            assert(['bitmap', 'image'].includes(gpu.source), 'Direct browser upload expected');
                        } else assert.equal(gpu.source, 'buffer');
                        if (api === 'texture' && sink === 'resource-reuse') {
                            assert.equal(gpu.textures, 1, 'Expected two updates of the same WebGL texture');
                        }
                    }
                }
            }
        }
        for (let round = 0; round < rounds; ++round) {
            for (let i = 0; i < cases.length; ++i) {
                const [codec, sink] = cases[(i + 3 * round) % cases.length];
                const observation = await trial(browser, origin, codec, sink);
                report.runs.push({ round: round + 1, ...observation });
            }
        }
        // The same decoder must return the same probe values through both texture paths.
        const pixels = new Map();
        for (const run of report.runs) {
            if (!run.pixels) continue;
            const decoder = run.codec.replace(/-(load|buffer)$/, '');
            if (pixels.has(decoder)) assert.deepEqual(run.pixels, pixels.get(decoder));
            else pixels.set(decoder, run.pixels);
        }
        for (const [codec, sink] of cases) {
            const selected = report.runs.filter(r => r.codec === codec && r.sink === sink);
            const summary = {};
            for (const [column, key] of metrics.entries()) {
                const first = selected.map(r => r.samples[0][column]);
                const repeated = selected.flatMap(r => r.samples.slice(1).map(s => s[column]));
                summary[key] = { first_median: percentile(first, .5), warm_median: percentile(repeated, .5),
                    warm_p95: percentile(repeated, .95) };
            }
            report.summary[codec + '/' + sink] = summary;
        }
        if (values['texture-apis']) assert.deepEqual(await textureBundleFiles(values.bundle), {
            engine: report.engine, engine_js: report.engine_js, sidecar: report.sidecar
        });
        await fs.writeFile(values.output, JSON.stringify(report) + '\n');
        console.table(Object.fromEntries(Object.entries(report.summary).map(([name, row]) =>
            [name, Object.fromEntries(metrics.map(key => [key, row[key].warm_median]))])));
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
