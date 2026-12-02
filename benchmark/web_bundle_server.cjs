// Local static server for release benchmarks. Cross-origin isolation enables high-resolution timers.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');

async function textureBundleFiles(dir) {
    const names = await fs.readdir(dir);
    async function describe(file) {
        const bytes = await fs.readFile(path.join(dir, file));
        return {file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
    }
    const [engine, engine_js, sidecar] = await Promise.all([
        describe(names.find(name => name.endsWith('.wasm'))),
        describe(names.find(name => name.endsWith('_wasm.js'))),
        describe('avif/decoder.wasm')
    ]);
    return {engine, engine_js, sidecar};
}

async function serveBundle(dir) {
    const root = path.resolve(dir);
    await fs.access(path.join(root, 'index.html'));
    const mime = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json',
        '.wasm': 'application/wasm', '.png': 'image/png', '.css': 'text/css' };
    const server = http.createServer(async (req, res) => {
        try {
            const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
            const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
            if (req.method !== 'GET' || !file.startsWith(root + path.sep)) {
                res.writeHead(404).end();
                return;
            }
            const bytes = await fs.readFile(file);
            res.writeHead(200, {
                'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
                'Content-Length': bytes.length, 'Cache-Control': 'no-store',
                'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'
            }).end(bytes);
        } catch { res.writeHead(404).end(); }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

module.exports = { serveBundle, textureBundleFiles };
