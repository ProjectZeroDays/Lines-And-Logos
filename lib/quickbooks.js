/* QuickBooks Online — OAuth2 (authorization code) + minimal accounting API client.
 * Env: QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REDIRECT_URI, QBO_ENVIRONMENT (sandbox|production).
 * QBO_AUTH_BASE / QBO_API_BASE / QBO_TOKEN_URL override endpoints (used by tests).
 * Tokens live in db.settings.integrations.quickbooks (never returned by the API). */
const crypto = require('crypto');
const { request } = require('./net');

const env = () => process.env.QBO_ENVIRONMENT === 'production' ? 'production' : 'sandbox';
const cfg = () => ({
  clientId: process.env.QBO_CLIENT_ID || '',
  clientSecret: process.env.QBO_CLIENT_SECRET || '',
  redirectUri: process.env.QBO_REDIRECT_URI || ((process.env.PUBLIC_URL || '').replace(/\/$/, '') + '/api/integrations/quickbooks/callback'),
  authBase: process.env.QBO_AUTH_BASE || 'https://appcenter.intuit.com/connect/oauth2',
  tokenUrl: process.env.QBO_TOKEN_URL || 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
  revokeUrl: process.env.QBO_REVOKE_URL || 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
  apiBase: (process.env.QBO_API_BASE || (env() === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com')).replace(/\/$/, ''),
});
const configured = () => { const c = cfg(); return !!(c.clientId && c.clientSecret && /^https?:\/\//.test(c.redirectUri)); };

const states = new Map();   // CSRF state -> expiry
function authorizeUrl() {
  const c = cfg();
  const now = Date.now();
  for (const [k, v] of states) if (v < now) states.delete(k);
  const state = crypto.randomBytes(16).toString('hex');
  states.set(state, now + 10 * 60e3);
  const q = new URLSearchParams({ client_id: c.clientId, response_type: 'code', scope: 'com.intuit.quickbooks.accounting', redirect_uri: c.redirectUri, state });
  return c.authBase + '?' + q.toString();
}
const consumeState = (s) => { const ok = states.has(s) && states.get(s) >= Date.now(); states.delete(s); return ok; };

const basic = () => { const c = cfg(); return 'Basic ' + Buffer.from(c.clientId + ':' + c.clientSecret).toString('base64'); };
async function tokenCall(params) {
  const r = await request(cfg().tokenUrl, { method: 'POST', retries: 0,
    headers: { Authorization: basic(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString() });
  return r.json || {};
}
const store = (q, t) => {
  q.accessToken = t.access_token; q.refreshToken = t.refresh_token || q.refreshToken;
  q.expiresAt = Date.now() + (Number(t.expires_in) || 3600) * 1000;
  q.refreshExpiresAt = Date.now() + (Number(t.x_refresh_token_expires_in) || 8640000) * 1000;
};

async function exchangeCode(q, code, realmId) {
  const t = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: cfg().redirectUri });
  if (!t.access_token) throw new Error('QuickBooks did not return an access token');
  store(q, t); q.connected = true; q.realmId = String(realmId || ''); q.environment = env(); q.connectedAt = new Date().toISOString();
}

async function validToken(q) {
  if (!q.connected || !q.refreshToken) { const e = new Error('QuickBooks not connected'); e.code = 'NOT_CONNECTED'; throw e; }
  if (q.accessToken && q.expiresAt && q.expiresAt - Date.now() > 60e3) return q.accessToken;
  const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: q.refreshToken });
  if (!t.access_token) throw new Error('QuickBooks token refresh failed');
  store(q, t);
  return q.accessToken;
}

async function api(q, path, onTokenChange) {
  const tok = await validToken(q);
  if (onTokenChange) onTokenChange();
  const c = cfg();
  const sep = path.includes('?') ? '&' : '?';
  const r = await request(`${c.apiBase}/v3/company/${encodeURIComponent(q.realmId)}/${path}${sep}minorversion=70`,
    { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } });
  return r.json || {};
}

async function revoke(q) {
  if (!q.refreshToken) return;
  try { await request(cfg().revokeUrl, { method: 'POST', retries: 0, headers: { Authorization: basic(), 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ token: q.refreshToken }) }); }
  catch { /* best effort: local disconnect proceeds regardless */ }
}

const clear = (q) => { for (const k of ['accessToken', 'refreshToken', 'expiresAt', 'refreshExpiresAt', 'realmId', 'connectedAt']) delete q[k]; q.connected = false; q.realmId = ''; };

module.exports = { configured, authorizeUrl, consumeState, exchangeCode, api, revoke, clear, env };
