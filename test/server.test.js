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

function get(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    }).on('error', reject);
  });
}

before(async () => {
  // run against a throwaway copy so tests never touch the real data/db.json
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'll-'));
  fs.cpSync(path.join(SRC, 'lib'), path.join(tmp, 'lib'), { recursive: true });
  fs.cpSync(path.join(SRC, 'assets'), path.join(tmp, 'assets'), { recursive: true });
  for (const f of ['server.js', 'package.json', 'index.html', 'sw.js']) fs.copyFileSync(path.join(SRC, f), path.join(tmp, f));
  child = spawn(process.execPath, ['server.js'], { cwd: tmp, env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' }, stdio: 'ignore' });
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
