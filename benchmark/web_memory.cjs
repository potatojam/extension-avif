#!/usr/bin/env node
// Measure macOS RSS outside the renderer while the real Defold application creates textures.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { serveBundle, textureBundleFiles } = require('./web_bundle_server.cjs');
const { rejectBrowserAvif } = require('./web_reject_avif.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const { values } = parseArgs({ options: {
    stock: {type: 'string'}, default: {type: 'string'}, output: {type: 'string'},
    rounds: {type: 'string', default: '5'}, single: {type: 'string', default: '3'},
    channel: {type: 'string', default: 'chrome'}, cases: {type: 'string'}, 'texture-apis': {type: 'boolean'}
}});
if (process.platform !== 'darwin' || !values.default || !values.output)
    throw Error('On macOS, supply --default DEFAULT_BUNDLE --output RESULTS.json [--stock STOCK_BUNDLE]');
const rounds = Number(values.rounds), singleRounds = Number(values.single);
assert(Number.isInteger(rounds) && rounds >= 0 && Number.isInteger(singleRounds) && singleRounds >= 0);
const names = values.cases?.split(',');
const imageBundle = values.stock ? 'stock' : 'default';
const bundleNames = values.stock ? ['stock', 'default'] : ['default'];
const cases = [];
for (const sink of ['resource', 'gui']) {
    const avif = values['texture-apis'] ? ['avif-browser', 'texture-browser', 'avif-sidecar', 'texture-sidecar']
        : ['avif-browser', 'avif-sidecar'];
    for (const [bundle, codec] of [
        ...avif.map(codec => ['default', codec]),
        [imageBundle, sink === 'resource' ? 'png-buffer' : 'png-load'],
        [imageBundle, sink === 'resource' ? 'jpeg-buffer' : 'jpeg-load']
    ]) cases.push({key: codec + '/' + sink, bundle, codec, sink, iterations: 11});
}
for (const bundle of bundleNames) {
    cases.push({key: 'control/' + bundle, bundle, codec: 'avif-browser', sink: 'resource', control: true, iterations: 11});
}

async function identifyProcesses(browser, page) {
    // Match a unique mark originating in this tab to a traced OS renderer PID.
    // Tracing ends before RSS sampling begins. Chrome may have a spare renderer.
    const session = await browser.newBrowserCDPSession();
    const mark = 'avif-rss-' + randomUUID();
    const owners = new Set();
    session.on('Tracing.dataCollected', ({value}) => {
        for (const event of value) {
            if (event.name === mark && event.cat?.split(',').includes('blink.user_timing')) owners.add(event.pid);
        }
    });
    try {
        await session.send('Tracing.start', {categories: 'blink.user_timing', transferMode: 'ReportEvents'});
        try {
            await page.evaluate(key => { performance.mark(key); performance.clearMarks(key); }, mark);
        } finally {
            const done = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
            await session.send('Tracing.end');
            await done;
        }
        const {processInfo} = await session.send('SystemInfo.getProcessInfo');
        const renderer = processInfo.find(p => p.type === 'renderer' && owners.has(p.id));
        const gpus = processInfo.filter(p => p.type.toLowerCase() === 'gpu');
        assert(owners.size === 1 && renderer && gpus.length === 1, 'Expected exactly one tab renderer and GPU');
        return {renderer: renderer.id, gpu: gpus[0].id};
    } finally { await session.detach(); }
}

function exposeWasmCapacity() {
    // Weak observation lets the idle sidecar instance and its memory be collected.
    let secondary;
    for (const name of ['instantiate', 'instantiateStreaming']) {
        const original = WebAssembly[name];
        if (!original) continue;
        WebAssembly[name] = async function(...args) {
            const result = await original.apply(WebAssembly, args);
            const exports = (result.instance || result).exports;
            if (exports?.avif_decode_rgba) secondary = new WeakRef(exports.memory);
            return result;
        };
    }
    window.avifMemoryHeaps = () => ({
        engine: window.Module?.HEAPU8?.byteLength ?? null,
        sidecar: secondary?.deref()?.buffer.byteLength ?? 0
    });
}

async function sampler(pids) {
    const child = spawn('python3', [path.join(__dirname, 'web_memory_sample.py'),
        String(pids.renderer), String(pids.gpu)], {stdio: ['pipe', 'pipe', 'inherit']});
    const lines = readline.createInterface({input: child.stdout})[Symbol.asyncIterator]();
    async function read() {
        const {done, value} = await lines.next();
        assert(!done, 'OS memory sampler exited early');
        return value;
    }
    assert.equal(await read(), 'ready');
    return {
        mark: async name => { child.stdin.write(name + '\n'); assert.equal(await read(), name); },
        finish: async () => { child.stdin.end('done\n'); return JSON.parse(await read()); },
        close: () => { if (child.exitCode === null) child.kill(); }
    };
}

async function trial(test, origin) {
    const browser = await chromium.launch({channel: values.channel, headless: true,
        args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding']});
    let osSampler;
    try {
        const context = await browser.newContext();
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.addInitScript(exposeWasmCapacity);
        if (test.codec.endsWith('-sidecar')) await page.addInitScript(rejectBrowserAvif, false);
        const params = new URLSearchParams({codec: test.codec, sink: test.sink, memory: '1',
            control: test.control ? '1' : '0', iterations: String(test.iterations)});
        if (values['texture-apis'] && test.codec.startsWith('avif-')) params.set('texture_compare', '1');
        await page.goto(origin + '/?' + params);
        const phase = async label => {
            await page.waitForFunction(value => window.avifMemoryPhase === value || window.avifCompareError,
                label, {timeout: 30000});
            const error = await page.evaluate(() => window.avifCompareError);
            assert.ifError(error ? new Error(error) : null);
        };
        const advance = () => page.evaluate(() => { window.avifMemoryNext = true; });
        const heaps = () => page.evaluate(() => window.avifMemoryHeaps());
        await phase('baseline');
        const pids = await identifyProcesses(browser, page);
        const cdp = await context.newCDPSession(page);
        // Discard transient startup and tracing garbage before measuring the resident baseline.
        await cdp.send('HeapProfiler.collectGarbage');
        await delay(350);
        osSampler = await sampler(pids);
        const capacity = {baseline: await heaps()};
        await osSampler.mark('baseline');
        await delay(250);
        await osSampler.mark('decode');
        await advance();
        await phase('loaded');
        await osSampler.mark('loaded');
        capacity.loaded = await heaps();
        await delay(250);
        await osSampler.mark('release');
        await advance();
        await phase('released');
        // Wait beyond the sidecar's 1s instance-eviction timer.
        await delay(2000);
        await osSampler.mark('idle');
        capacity.idle = await heaps();
        await delay(250);
        await osSampler.mark('collect');
        await cdp.send('HeapProfiler.collectGarbage');
        await delay(150);
        await osSampler.mark('collected');
        capacity.collected = await heaps();
        await delay(250);
        const phases = await osSampler.finish();
        await advance();
        await page.waitForFunction(() => window.avifCompareResult || window.avifCompareError);
        const {result, error, transfers} = await page.evaluate(() => ({
            result: window.avifCompareResult, error: window.avifCompareError,
            transfers: performance.getEntriesByType('resource').filter(
                r => new URL(r.name).pathname === '/avif/decoder.wasm').length
        }));
        assert.ifError(error ? new Error(error) : null);
        assert.deepEqual(errors, []);
        assert.equal(Object.keys(result.samples).length, test.control ? 0 : test.iterations);
        assert.equal(transfers, test.codec.endsWith('-sidecar') && !test.control ? 1 : 0);
        if (test.codec.startsWith('texture-')) {
            assert.equal(result.upload, test.codec.endsWith('-sidecar') ? 'sidecar' : 'bitmap');
        }
        assert(Object.values(capacity).every(heaps => heaps.engine > 0), 'Engine heap was not observed');
        assert.equal(capacity.loaded.sidecar > 0, transfers > 0, 'Unexpected separate decoder heap');
        return {...test, browser: browser.version(), pids, encoded_bytes: result.encoded_bytes,
            width: result.width, height: result.height, pixels: result.pixels,
            sidecar_transfers: transfers, capacity, phases};
    } finally {
        osSampler?.close();
        await browser.close();
    }
}

async function main() {
    const servers = {};
    const report = {cpu: os.cpus()[0].model, os: os.release(), rounds, single_sprite_rounds: singleRounds,
        units: 'bytes', runs: []};
    try {
        if (values['texture-apis']) report.bundle_files = await textureBundleFiles(values.default);
        for (const key of bundleNames) servers[key] = await serveBundle(values[key]);
        const selected = cases.filter(c => !names || names.includes(c.key));
        const singles = cases.filter(c => !c.control && c.sink === 'resource')
            .map(c => ({...c, iterations: 1, key: c.key + '-single'}))
            .filter(c => !names || names.includes(c.key));
        for (let round = 0; round < Math.max(rounds, singleRounds); ++round) {
            const batch = [];
            if (round < rounds) {
                for (let i = 0; i < selected.length; i++) batch.push(selected[(i + 3 * round) % selected.length]);
            }
            if (round < singleRounds) {
                for (let i = 0; i < singles.length; i++) batch.push(singles[(i + round) % singles.length]);
            }
            for (const test of batch) {
                const run = await trial(test, servers[test.bundle].origin);
                report.runs.push({round: round + 1, ...run});
                await fs.writeFile(values.output + '.partial', JSON.stringify(report) + '\n');
                const baseline = run.phases.baseline.renderer.rss.median;
                const increase = run.phases.decode.renderer.rss.peak - baseline;
                console.log('Round %d %s renderer baseline %s MiB, peak delta %s MiB', round + 1, test.key,
                    (baseline / 1048576).toFixed(1), (increase / 1048576).toFixed(1));
            }
        }
        assert(report.runs.length > 0, 'No cases matched');
        if (values['texture-apis']) assert.deepEqual(await textureBundleFiles(values.default), report.bundle_files);
        await fs.rename(values.output + '.partial', values.output);
    } finally {
        await Promise.all(Object.values(servers).map(s => new Promise(resolve => s.server.close(resolve))));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
