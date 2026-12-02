// node tests/texture_web.cjs <HTML5 bundle built with --settings tests/texture.project>
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { serveBundle } = require('../benchmark/web_bundle_server.cjs');
const { installTextureProbe } = require('../benchmark/web_texture_probe.cjs');
const { rejectBrowserAvif } = require('../benchmark/web_reject_avif.cjs');

async function run(browser, url, version, fallback) {
    const page = await browser.newPage();
    try {
        await page.addInitScript(installTextureProbe);
        if (fallback) await page.addInitScript(rejectBrowserAvif, false);
        let downloads = 0;
        page.on('request', request => {
            if (new URL(request.url()).pathname.endsWith('/avif/decoder.wasm')) downloads++;
        });
        await page.goto(url);
        await page.waitForFunction(() => window.avifTextureTest, undefined, { timeout: 60000 });
        const { result, rgb, webgl2 } = await page.evaluate(async () => ({
            result: window.avifTextureTest, rgb: await window.avifRgbTexture,
            webgl2: !!document.querySelector('#canvas').getContext('webgl2')
        }));
        assert(result.ok, result.details);
        assert.equal(webgl2, version === 2);
        // The fixture submits a truncated AVIF, which needs the fallback even on a capable browser.
        assert.equal(downloads, 1);
        assert.equal(rgb.probes[0][3], 0);
        assert.equal(rgb.probes[1][3], 255);
        assert(rgb.probes[4][3] > 0 && rgb.probes[4][3] < 255, 'RGB destination lost translucent pixels');
        assert.equal(rgb.source, fallback ? 'buffer' : 'bitmap');
        return result.details;
    } finally { await page.close(); }
}

async function main() {
    const { server, origin } = await serveBundle(process.argv[2]);
    try {
        for (const version of [1, 2]) {
            const args = version === 1 ? ['--disable-webgl2'] : [];
            const browser = await chromium.launch({ channel: 'chrome', args });
            try {
                for (const fallback of [false, true]) {
                    console.log('WebGL', version, await run(browser, origin, version, fallback));
                }
            } finally { await browser.close(); }
        }
    } finally { await new Promise(resolve => server.close(resolve)); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
