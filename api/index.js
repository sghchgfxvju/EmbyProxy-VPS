const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const DATA = '/tmp/embyproxy-data';
try {
fs.mkdirSync(DATA, { recursive: true });
const routes = [{ prefix: 'leguan', target: 'https://emby.dijia.de:443,https://xyemby.kingba.com:443', mode: 'off', cache_img: true, relay_media: 'on', v6: 'auto', icon: '', remark: '乐观', nodeUser: '', nodePass: '', kaToken: '', sort_order: 1, createdAt: '2026-12-13 14:16:00' }];
fs.writeFileSync(path.join(DATA, 'routes.json'), JSON.stringify(routes, null, 2));
const config = { adminToken: process.env.ADMIN_TOKEN || 'changeme_please', adminPass: null, subscribers: [], frontendDomain: '', backendDomain: '', networkPreference: 'auto', ipguard: { mode: 'off', ips: [], countries: [], redirect: '' }, ipguardTrusted: [], subUsers: [] };
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(config, null, 2));
} catch (e) { console.error('seed failed', e); }
function mapPath(p) {
if (typeof p !== 'string') return p;
const i = p.indexOf('/data/');
if (i >= 0) return DATA + p.slice(i + 5);
if (p.endsWith('/data')) return DATA;
return p;
}
for (const m of ['mkdirSync','writeFileSync','readFileSync','existsSync','renameSync','unlinkSync','readdirSync','statSync','createReadStream','createWriteStream','appendFileSync','copyFileSync','rmSync']) {
if (!fs[m]) continue;
const orig = fs[m].bind(fs);
fs[m] = function (...args) { return orig(...args.map((a, idx) => idx < 2 ? mapPath(a) : a)); };
}
if (fs.promises) {
for (const m of ['mkdir','writeFile','readFile','rename','unlink','readdir','stat','appendFile','copyFile','rm']) {
if (!fs.promises[m]) continue;
const orig = fs.promises[m].bind(fs.promises);
fs.promises[m] = function (...args) { return orig(...args.map((a, idx) => idx < 2 ? mapPath(a) : a)); };
}
}
process.env.PORT = '3333';
console.log('starting embyproxy server');
require('../server.js');
console.log('embyproxy server required');
let ready = null;
function waitReady() {
if (!ready) {
ready = new Promise((resolve) => {
const started = Date.now();
const check = () => {
const s = net.connect(3333, '127.0.0.1');
s.on('connect', () => { s.end(); console.log('server ready'); resolve(true); });
s.on('error', () => { if (Date.now() - started > 8000) resolve(false); else setTimeout(check, 100); });
};
check();
});
}
return ready;
}
module.exports = async (req, res) => {
console.log('request', req.method, req.url);
if (req.url && req.url.startsWith('/__ping')) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('pong'); return; }
const ok = await waitReady();
if (!ok) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('server not ready'); return; }
const headers = { ...req.headers };
delete headers['content-length'];
headers.host = '127.0.0.1:3333';
const proxy = http.request({ host: '127.0.0.1', port: 3333, method: req.method, path: req.url, headers }, (up) => {
console.log('upstream status', up.statusCode, req.url);
res.writeHead(up.statusCode, up.headers);
up.pipe(res);
});
proxy.setTimeout(50000, () => proxy.destroy(new Error('upstream timeout')));
proxy.on('error', (e) => {
console.error('proxy error', e.message);
if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
res.end('proxy error: ' + e.message);
});
if (req.method === 'GET' || req.method === 'HEAD') { proxy.end(); return; }
const chunks = [];
req.on('data', (c) => chunks.push(c));
req.on('end', () => proxy.end(Buffer.concat(chunks)));
req.on('error', () => proxy.end());
};
