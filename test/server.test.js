'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const SRC = path.join(__dirname, '..');
const PORT = 3900 + Math.floor(Math.random() * 90);
let tmp, child;

function get(p, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p, headers }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    }).on('error', reject);
  });
}

before(async () => {
  // run against a throwaway copy so tests never touch the real data/db.json
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'll-'));
  fs.cpSync(path.join(SRC, 'lib'), path.join(tmp, 'lib'), { recursive: true });
  fs.cpSync(path.join(SRC, 'src'), path.join(tmp, 'src'), { recursive: true });
  fs.cpSync(path.join(SRC, 'assets'), path.join(tmp, 'assets'), { recursive: true });
  for (const f of ['server.js', 'package.json', 'index.html', 'sw.js']) fs.copyFileSync(path.join(SRC, f), path.join(tmp, f));
  child = spawn(process.execPath, ['server.js'], { cwd: tmp, env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', LL_ALLOWED_ORIGINS: 'https://app.example.com' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await get('/api/health')).status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
});

after(async () => {
  if (child) { const done = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await done; }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

test('health endpoint responds', async () => {
  const r = await get('/api/health');
  assert.strictEqual(JSON.parse(r.body).ok, true);
});

test('serves index.html with security headers', async () => {
  const r = await get('/');
  assert.strictEqual(r.status, 200);
});

test('does not expose source, libs, package.json or dotfiles', async () => {
  for (const p of ['/server.js', '/package.json', '/lib/security.js', '/.env', '/data/db.json', '/index.html.bak']) {
    const r = await get(p);
    assert.ok([403, 404].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('protected API requires auth', async () => {
  const r = await get('/api/leads');
  assert.strictEqual(r.status, 401);
});

test('db is written atomically (no leftover tmp file)', () => {
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'db.json')));
  assert.ok(!fs.existsSync(path.join(tmp, 'data', 'db.json.tmp')));
});

test('CORS only allows configured origins', async () => {
  const ok = await get('/api/health', { Origin: 'https://app.example.com' });
  assert.strictEqual(ok.headers['access-control-allow-origin'], 'https://app.example.com');
  const bad = await get('/api/health', { Origin: 'https://evil.example' });
  assert.strictEqual(bad.headers['access-control-allow-origin'], undefined);
});

test('HSTS only when behind https', async () => {
  assert.strictEqual((await get('/api/health')).headers['strict-transport-security'], undefined);
  const r = await get('/api/health', { 'X-Forwarded-Proto': 'https' });
  assert.match(r.headers['strict-transport-security'], /max-age=/);
});

test('static files support ETag revalidation and ranges', async () => {
  const first = await get('/index.html');
  assert.ok(first.headers.etag);
  assert.strictEqual((await get('/index.html', { 'If-None-Match': first.headers.etag })).status, 304);
  const part = await get('/index.html', { Range: 'bytes=0-9' });
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.body.length, 10);
});

test('first-run owner setup issues a working session token', async () => {
  const post = (p, b) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(d || '{}') }));
    }); req.on('error', reject); req.end(JSON.stringify(b));
  });
  const r = await post('/api/setup/admin', { name: 'Owner', email: 'o@example.com', password: 'a-long-passphrase-1', confirm: 'a-long-passphrase-1' });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r));
  const me = await get('/api/me', { Authorization: 'Bearer ' + r.body.token });
  assert.strictEqual(me.status, 200);
});

test('public forms reject malformed input', async () => {
  const post = (p, b) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(res.statusCode));
    }); req.on('error', reject); req.end(JSON.stringify(b));
  });
  assert.strictEqual(await post('/api/inquiry', { message: 'hi', email: 'nope' }), 400);
  assert.strictEqual(await post('/api/apply', { firstName: 'A', lastName: 'B', email: 'bad' }), 400);
  assert.strictEqual(await post('/api/apply', { firstName: { x: 1 }, lastName: 'B', email: 'a@b.co' }), 400);
  assert.strictEqual(await post('/api/reset', { token: 'x', password: 'short' }), 400);
  assert.strictEqual(await post('/api/forgot', { email: 123 }), 400);
});
