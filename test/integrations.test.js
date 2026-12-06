'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SRC = path.join(__dirname, '..');
const BASE_PORT = 3800 + Math.floor(Math.random() * 90) * 2;
const WHSEC = 'whsec_test_secret';
const TW_TOKEN = 'tw_auth_token';

const mock = { seen: [], balanceFails: 1 };
let mockServer, mockPort;
const servers = {};   // name -> { child, port, tmp }

function startMock() {
  return new Promise(resolve => {
    mockServer = http.createServer((req, res) => {
      let body = ''; req.on('data', c => body += c);
      req.on('end', () => {
        mock.seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.url.startsWith('/stripe/balance')) return mock.balanceFails-- > 0 ? send(503, { error: { message: 'busy' } }) : send(200, { available: [{ amount: 1234 }], livemode: false });
        if (req.url.startsWith('/stripe/charges') || req.url.startsWith('/stripe/payouts') || req.url.startsWith('/stripe/disputes')) return send(200, { data: [] });
        if (req.url === '/stripe/checkout/sessions') return send(200, { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
        if (req.url === '/qbo/token') return send(200, { access_token: 'at_1', refresh_token: 'rt_1', expires_in: 3600 });
        if (req.url === '/qbo/revoke') return send(200, {});
        if (req.url.startsWith('/qbo/api/v3/company/realm-9/query')) return send(200, { QueryResponse: { TaxRate: [{ Id: '1', Name: 'TN State', RateValue: '7', Active: true }] } });
        if (req.url.startsWith('/twilio/2010-04-01/Accounts/ACtest/Messages.json')) return send(201, { sid: 'SM1', status: 'queued' });
        send(404, { error: 'unexpected ' + req.url });
      });
    }).listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; resolve(); });
  });
}

function call(port, method, p, { headers = {}, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : (body !== undefined ? JSON.stringify(body) : undefined);
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { let json = null; try { json = JSON.parse(d); } catch {} resolve({ status: res.statusCode, json, text: d, headers: res.headers }); });
    });
    req.on('error', reject); req.end(data);
  });
}

async function startServer(name, port, env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'll-int-'));
  for (const d of ['lib', 'src', 'assets']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true });
  for (const f of ['server.js', 'package.json', 'index.html', 'sw.js']) fs.copyFileSync(path.join(SRC, f), path.join(tmp, f));
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/^(STRIPE_|QBO_|TWILIO_|PUBLIC_URL)/.test(k)) delete clean[k];
  const child = spawn(process.execPath, ['server.js'], { cwd: tmp, env: { ...clean, PORT: String(port), NODE_ENV: 'production', LL_HTTP_RETRY_MS: '10', ...env }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await call(port, 'GET', '/api/health')).status === 200) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  const r = await call(port, 'POST', '/api/setup/admin', { body: { name: 'Owner', email: 'o@example.com', password: 'a-long-passphrase-1', confirm: 'a-long-passphrase-1' } });
  servers[name] = { child, port, tmp, auth: { Authorization: 'Bearer ' + r.json.token } };
}

before(async () => {
  await startMock();
  await startServer('off', BASE_PORT, {});
  await startServer('on', BASE_PORT + 1, {
    PUBLIC_URL: 'http://ll.test',
    STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_API_BASE: `http://127.0.0.1:${mockPort}/stripe`,
    QBO_CLIENT_ID: 'cid', QBO_CLIENT_SECRET: 'csecret', QBO_AUTH_BASE: 'https://qbo.test/authorize',
    QBO_TOKEN_URL: `http://127.0.0.1:${mockPort}/qbo/token`, QBO_REVOKE_URL: `http://127.0.0.1:${mockPort}/qbo/revoke`, QBO_API_BASE: `http://127.0.0.1:${mockPort}/qbo/api`,
    TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: TW_TOKEN, TWILIO_FROM: '+15550001111', TWILIO_API_BASE: `http://127.0.0.1:${mockPort}/twilio`,
  });
});

after(async () => {
  for (const s of Object.values(servers)) {
    const done = new Promise(r => s.child.once('exit', r)); s.child.kill('SIGTERM'); await done;
    fs.rmSync(s.tmp, { recursive: true, force: true, maxRetries: 5 });
  }
  mockServer.close();
});

const off = () => servers.off, on = () => servers.on;

test('unconfigured: integrations report "not configured" and never fake success', async () => {
  const s = off();
  const i = (await call(s.port, 'GET', '/api/integrations', { headers: s.auth })).json;
  assert.strictEqual(i.stripe.mode, 'not-configured');
  assert.strictEqual(i.quickbooks.mode, 'not-configured');
  assert.strictEqual(i.sms.mode, 'not-configured');
  for (const [m, p, b] of [['POST', '/api/stripe/checkout', { invoiceId: 'x' }], ['POST', '/api/integrations/quickbooks/connect', {}], ['POST', '/api/sms/test', { to: '+15551234567' }]]) {
    const r = await call(s.port, m, p, { headers: s.auth, body: b });
    assert.strictEqual(r.status, 503, p);
    assert.strictEqual(r.json.configured, false);
  }
  const ov = (await call(s.port, 'GET', '/api/stripe/overview', { headers: s.auth })).json;
  assert.strictEqual(ov.source, 'not-configured');
});

test('stripe webhook: rejects bad signatures, applies a payment once (idempotent)', async () => {
  const s = on();
  const inv = (await call(s.port, 'POST', '/api/invoices', { headers: s.auth, body: { customer: 'Acme', total: 100, amount: 100, status: 'sent', items: [{ description: 'Job', amount: 100 }] } })).json;
  assert.ok(inv.id, 'invoice created');
  const event = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', amount_total: 10000, metadata: { invoiceId: inv.id }, total_details: { amount_tax: 0 } } } };
  const raw = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = (body, secret = WHSEC) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(t + '.' + body).digest('hex')}`;
  const bad = await call(s.port, 'POST', '/api/stripe/webhook', { raw, headers: { 'stripe-signature': sig(raw, 'wrong') } });
  assert.strictEqual(bad.status, 400);
  const ok = await call(s.port, 'POST', '/api/stripe/webhook', { raw, headers: { 'stripe-signature': sig(raw) } });
  assert.strictEqual(ok.status, 200);
  const dup = await call(s.port, 'POST', '/api/stripe/webhook', { raw, headers: { 'stripe-signature': sig(raw) } });
  assert.strictEqual(dup.json.duplicate, true);
  const pays = (await call(s.port, 'GET', '/api/payments', { headers: s.auth })).json;
  assert.strictEqual(pays.filter(p => p.invoiceId === inv.id).length, 1);
  const after = (await call(s.port, 'GET', '/api/invoices', { headers: s.auth })).json.find(x => x.id === inv.id);
  assert.strictEqual(after.status, 'paid');
});

test('stripe client retries transient 5xx on reads and sends an idempotency key on checkout', async () => {
  const s = on();
  const ov = (await call(s.port, 'GET', '/api/stripe/overview', { headers: s.auth })).json;
  assert.strictEqual(ov.source, 'stripe-live');
  assert.strictEqual(mock.seen.filter(r => r.url.startsWith('/stripe/balance')).length, 2);
  const inv = (await call(s.port, 'POST', '/api/invoices', { headers: s.auth, body: { customer: 'Beta', total: 50, status: 'sent', items: [{ description: 'Job', amount: 50 }] } })).json;
  const co = await call(s.port, 'POST', '/api/stripe/checkout', { headers: s.auth, body: { invoiceId: inv.id } });
  assert.strictEqual(co.json.url, 'https://checkout.stripe.test/cs_1');
  const sent = mock.seen.find(r => r.url === '/stripe/checkout/sessions');
  assert.match(sent.headers['idempotency-key'], /^ll-co-/);
  assert.match(sent.headers.authorization, /^Bearer sk_test_123$/);
});

test('quickbooks OAuth2: state-checked callback, token exchange, tax sync, no token leakage', async () => {
  const s = on();
  const c = await call(s.port, 'POST', '/api/integrations/quickbooks/connect', { headers: s.auth, body: {} });
  const url = new URL(c.json.authorizeUrl);
  assert.strictEqual(url.searchParams.get('client_id'), 'cid');
  assert.strictEqual(url.searchParams.get('redirect_uri'), 'http://ll.test/api/integrations/quickbooks/callback');
  const badCb = await call(s.port, 'GET', '/api/integrations/quickbooks/callback?code=c&realmId=realm-9&state=forged');
  assert.match(badCb.headers.location, /qbo=error/);
  const goodCb = await call(s.port, 'GET', `/api/integrations/quickbooks/callback?code=c&realmId=realm-9&state=${url.searchParams.get('state')}`);
  assert.match(goodCb.headers.location, /qbo=connected/);
  const tok = mock.seen.find(r => r.url === '/qbo/token');
  assert.match(tok.headers.authorization, /^Basic /);
  assert.match(tok.body, /grant_type=authorization_code/);
  const sync = await call(s.port, 'POST', '/api/integrations/quickbooks/sync-taxes', { headers: s.auth, body: {} });
  assert.strictEqual(sync.json.synced, 1);
  assert.match(mock.seen.find(r => r.url.startsWith('/qbo/api/')).headers.authorization, /^Bearer at_1$/);
  const settings = (await call(s.port, 'GET', '/api/settings', { headers: s.auth })).text;
  assert.ok(!/at_1|rt_1|csecret/.test(settings), 'tokens must not appear in settings');
  const dis = await call(s.port, 'POST', '/api/integrations/quickbooks/disconnect', { headers: s.auth, body: {} });
  assert.strictEqual(dis.json.ok, true);
  assert.ok(mock.seen.some(r => r.url === '/qbo/revoke'));
});

test('twilio SMS: sends with basic auth, verifies webhook signatures', async () => {
  const s = on();
  const r = await call(s.port, 'POST', '/api/sms/test', { headers: s.auth, body: { to: '(555) 123-4567' } });
  assert.strictEqual(r.json.sid, 'SM1');
  const sent = mock.seen.find(x => x.url.startsWith('/twilio/'));
  assert.match(sent.headers.authorization, /^Basic /);
  assert.match(sent.body, /To=%2B15551234567/);
  const params = { MessageSid: 'SM1', MessageStatus: 'delivered' };
  const form = new URLSearchParams(params).toString();
  const mac = crypto.createHmac('sha1', TW_TOKEN).update('http://ll.test/api/sms/webhook' + Object.keys(params).sort().map(k => k + params[k]).join('')).digest('base64');
  const hdr = { 'content-type': 'application/x-www-form-urlencoded' };
  assert.strictEqual((await call(s.port, 'POST', '/api/sms/webhook', { raw: form, headers: { ...hdr, 'x-twilio-signature': 'bogus' } })).status, 403);
  assert.strictEqual((await call(s.port, 'POST', '/api/sms/webhook', { raw: form, headers: { ...hdr, 'x-twilio-signature': mac } })).status, 200);
});

test('metrics and readiness endpoints', async () => {
  const s = on();
  assert.strictEqual((await call(s.port, 'GET', '/api/ready')).json.ok, true);
  assert.strictEqual((await call(s.port, 'GET', '/api/metrics')).status, 401);
  const m = (await call(s.port, 'GET', '/api/metrics', { headers: s.auth })).json;
  assert.ok(m.requests.total > 0);
  assert.strictEqual(m.integrations.stripe, true);
});
