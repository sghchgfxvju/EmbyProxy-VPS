const fs = require('fs');
const http = require('http');
const path = require('path');
const { Readable } = require('stream');

const DATA = '/tmp/embyproxy-data';
const STATE_PATH = 'embyproxy/state.json';
const LEGUAN = { prefix: 'leguan', target: 'https://emby.dijia.de:443,https://xyemby.kingba.com:443', mode: 'off', cache_img: true, relay_media: 'on', v6: 'auto', icon: '', remark: '乐观', nodeUser: '', nodePass: '', kaToken: '', sort_order: 1, createdAt: '2026-12-13 14:16:00' };

function baseConfig() {
  return { adminToken: process.env.ADMIN_TOKEN || 'changeme_please', adminPass: null, subscribers: [], frontendDomain: '', backendDomain: '', networkPreference: 'auto', ipguard: { mode: 'off', ips: [], countries: [], redirect: '' }, ipguardTrusted: [], subUsers: [] };
}

// The original server stores data under ./data or /data; on Vercel only /tmp is writable.
function mapPath(p) {
  if (typeof p !== 'string') return p;
  const i = p.indexOf('/data/');
  if (i >= 0) return DATA + p.slice(i + 5);
  if (p.endsWith('/data')) return DATA;
  return p;
}
for (const m of ['mkdirSync', 'writeFileSync', 'readFileSync', 'existsSync', 'renameSync', 'unlinkSync', 'readdirSync', 'statSync', 'createReadStream', 'createWriteStream', 'appendFileSync', 'copyFileSync', 'rmSync']) {
  if (!fs[m]) continue;
  const orig = fs[m].bind(fs);
  fs[m] = function (...args) { return orig(...args.map((a, idx) => idx < 2 ? mapPath(a) : a)); };
}
if (fs.promises) {
  for (const m of ['mkdir', 'writeFile', 'readFile', 'rename', 'unlink', 'readdir', 'stat', 'appendFile', 'copyFile', 'rm']) {
    if (!fs.promises[m]) continue;
    const orig = fs.promises[m].bind(fs.promises);
    fs.promises[m] = function (...args) { return orig(...args.map((a, idx) => idx < 2 ? mapPath(a) : a)); };
  }
}

let blob = null;
try { blob = require('@vercel/blob'); } catch (e) { console.error('blob sdk unavailable:', e && e.message); }

async function loadState() {
  let routes = [Object.assign({}, LEGUAN)];
  let config = baseConfig();
  let source = 'seed';
  if (blob && (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)) {
    try {
      const r = await blob.get(STATE_PATH, { access: 'private' });
      if (r && r.statusCode === 200 && r.stream) {
        const text = await new Response(r.stream).text();
        const s = JSON.parse(text);
        if (s && Array.isArray(s.routes) && s.routes.length) { routes = s.routes; source = 'blob'; }
        if (s && s.config && typeof s.config === 'object') config = Object.assign(baseConfig(), s.config);
      }
    } catch (e) { console.error('blob load failed:', e && e.message); }
  }
  config.adminToken = process.env.ADMIN_TOKEN || 'changeme_please';
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'routes.json'), JSON.stringify(routes, null, 2));
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(config, null, 2));
  console.log('state loaded from', source, 'routes', routes.length);
  return source;
}

async function persistState() {
  if (!blob) return false;
  try {
    const routes = JSON.parse(fs.readFileSync(path.join(DATA, 'routes.json'), 'utf8'));
    const config = JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'));
    delete config.adminToken;
    await blob.put(STATE_PATH, JSON.stringify({ routes, config, savedAt: new Date().toISOString() }), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
    console.log('state persisted, routes', Array.isArray(routes) ? routes.length : '?');
    return true;
  } catch (e) { console.error('blob persist failed:', e && e.message); return false; }
}

function pick(o, keys) {
  for (const k of keys) { if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; }
  return '';
}

function normRoute(r, i) {
  if (Array.isArray(r)) r = { prefix: r[0], target: r[1], remark: r[2] || '' };
  if (!r || typeof r !== 'object') return null;
  let target = pick(r, ['target', 'targets', 'url', 'upstream', 'origin', 'backend', 'host', 'domain', 'server', 'endpoint', 'address', 'link']);
  if (Array.isArray(target)) target = target.join(',');
  const prefix = String(pick(r, ['prefix', 'path', 'slug', 'route', 'key', 'id', 'name', 'alias'])).replace(/^\/+|\/+$/g, '');
  if (!prefix || !target) return null;
  const sortRaw = r.sort_order !== undefined ? r.sort_order : (r.sortOrder !== undefined ? r.sortOrder : (r.sort !== undefined ? r.sort : i + 1));
  return {
    prefix,
    target: String(target),
    mode: r.mode || 'off',
    cache_img: r.cache_img !== undefined ? !!r.cache_img : (r.cacheImg !== undefined ? !!r.cacheImg : true),
    relay_media: r.relay_media || r.relayMedia || 'on',
    v6: r.v6 || 'auto',
    icon: r.icon || '',
    remark: pick(r, ['remark', 'note', 'title', 'label', 'description']) || (r.name && r.name !== prefix ? r.name : ''),
    nodeUser: r.nodeUser || r.username || r.user || '',
    nodePass: r.nodePass || r.password || r.pass || '',
    kaToken: r.kaToken || '',
    sort_order: Number(sortRaw) || i + 1,
    createdAt: r.createdAt || r.created_at || ''
  };
}

function extractRoutes(body, depth) {
  if (!body || (depth || 0) > 4) return null;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { return null; } }
  if (Array.isArray(body)) return { routes: body, config: {} };
  if (typeof body !== 'object') return null;
  for (const k of ['routes', 'nodes', 'items', 'list', 'proxies', 'data', 'backup', 'state']) {
    let v = body[k];
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { continue; } }
    if (Array.isArray(v)) return { routes: v, config: body.config || {} };
    if (v && typeof v === 'object') {
      const inner = extractRoutes(v, (depth || 0) + 1);
      if (inner) return { routes: inner.routes, config: body.config || inner.config || {} };
      const vals = Object.entries(v).map(([kk, vv]) => (vv && typeof vv === 'object' && !Array.isArray(vv)) ? Object.assign({ prefix: kk }, vv) : null).filter(Boolean);
      if (vals.length && vals.some(x => pick(x, ['target', 'targets', 'url', 'upstream', 'host']))) return { routes: vals, config: body.config || {} };
    }
  }
  const vals = Object.entries(body).filter(([k]) => k !== 'config').map(([kk, vv]) => (vv && typeof vv === 'object' && !Array.isArray(vv)) ? Object.assign({ prefix: kk }, vv) : null).filter(Boolean);
  if (vals.length && vals.some(x => pick(x, ['target', 'targets', 'url', 'upstream', 'host']))) return { routes: vals, config: body.config || {} };
  return null;
}

function normalizeImport(body) {
  const ex = extractRoutes(body, 0);
  if (!ex) return null;
  const seen = new Set();
  const routes = [];
  ex.routes.forEach((r, i) => {
    const n = normRoute(r, i);
    if (!n) return;
    const k = n.prefix.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    routes.push(n);
  });
  if (!routes.length) return null;
  if (!seen.has('leguan')) {
    const maxSort = routes.reduce((m, r) => Math.max(m, Number(r.sort_order) || 0), 0);
    routes.push(Object.assign({}, LEGUAN, { sort_order: maxSort + 1 }));
  }
  const c = (ex.config && typeof ex.config === 'object') ? ex.config : {};
  const config = {};
  for (const k of ['frontendDomain', 'backendDomain', 'networkPreference']) { if (typeof c[k] === 'string') config[k] = c[k]; }
  return { routes, config };
}

let handler = null;
let initPromise = null;
let stateSource = 'seed';

async function init() {
  stateSource = await loadState();
  const origCreateServer = http.createServer;
  http.createServer = function (fn) {
    if (typeof fn === 'function') handler = fn;
    const fake = {
      listen: function (...args) { const cb = args.find(x => typeof x === 'function'); if (cb) cb(); return fake; },
      on: function () { return fake; },
      close: function (cb) { if (cb) cb(); return fake; }
    };
    return fake;
  };
  try { require('../server.js'); } finally { http.createServer = origCreateServer; }
  if (!handler) throw new Error('handler not captured');
  console.log('embyproxy loaded');
}

module.exports = async function (req, res) {
  try {
    if (!initPromise) initPromise = init();
    await initPromise;
  } catch (e) {
    initPromise = null;
    console.error('init failed', e);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'init failed' }));
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__ping') {
    let count = null;
    try { count = JSON.parse(fs.readFileSync(path.join(DATA, 'routes.json'), 'utf8')).length; } catch (e) {}
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, routes: count, source: stateSource, blob: !!blob, blobToken: !!process.env.BLOB_READ_WRITE_TOKEN, blobStore: !!process.env.BLOB_STORE_ID }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/routes/import') {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks);
      let body = null;
      try { body = JSON.parse(raw.toString('utf8')); } catch (e) {}
      console.log('import received, top-level:', Array.isArray(body) ? 'array(' + body.length + ')' : (body ? Object.keys(body).join(',') : 'unparsable'));
      const normalized = body ? normalizeImport(body) : null;
      console.log('import normalized routes:', normalized ? normalized.routes.length : 0);
      const buf = normalized ? Buffer.from(JSON.stringify(normalized)) : raw;
      const s = Readable.from([buf]);
      req.on = s.on.bind(s);
      req.once = s.once.bind(s);
      req.pipe = s.pipe.bind(s);
      req.read = s.read.bind(s);
      req.resume = s.resume.bind(s);
      req.pause = s.pause.bind(s);
      req.headers['content-length'] = String(buf.length);
    } catch (e) { console.error('import normalize failed:', e && e.message); }
  }
  if (req.method !== 'GET' && url.pathname.indexOf('/api/') === 0 && url.pathname !== '/api/login' && url.pathname !== '/api/logout' && url.pathname.indexOf('test') === -1) {
    const origEnd = res.end.bind(res);
    let finished = false;
    res.end = function (...args) {
      if (finished) return origEnd(...args);
      finished = true;
      if (res.statusCode >= 400) return origEnd(...args);
      persistState().then(() => origEnd(...args), () => origEnd(...args));
    };
  }
  try {
    await handler(req, res);
  } catch (e) {
    console.error('handler error', e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'handler error' }));
    }
  }
};
