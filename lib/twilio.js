/* Twilio SMS — env-configured, zero-dependency.
 * TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and one of TWILIO_FROM / TWILIO_MESSAGING_SERVICE_SID.
 * TWILIO_API_BASE overrides the endpoint (used by tests). */
const crypto = require('crypto');
const { request } = require('./net');

const cfg = () => ({
  sid: process.env.TWILIO_ACCOUNT_SID || '',
  token: process.env.TWILIO_AUTH_TOKEN || '',
  from: process.env.TWILIO_FROM || '',
  service: process.env.TWILIO_MESSAGING_SERVICE_SID || '',
  base: (process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/$/, ''),
});
const configured = () => { const c = cfg(); return !!(c.sid && c.token && (c.from || c.service)); };

const normalizePhone = (p) => {
  const d = String(p || '').replace(/[^\d+]/g, '');
  if (/^\+\d{8,15}$/.test(d)) return d;
  if (/^\d{10}$/.test(d)) return '+1' + d;
  if (/^1\d{10}$/.test(d)) return '+' + d;
  return null;
};

async function sendSms(to, text, idempotencyKey) {
  if (!configured()) { const e = new Error('SMS not configured'); e.code = 'NOT_CONFIGURED'; throw e; }
  const num = normalizePhone(to);
  if (!num) throw new Error('Invalid phone number');
  const c = cfg();
  const params = new URLSearchParams({ To: num, Body: String(text).slice(0, 1600) });
  if (c.service) params.set('MessagingServiceSid', c.service); else params.set('From', c.from);
  const headers = { Authorization: 'Basic ' + Buffer.from(c.sid + ':' + c.token).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' };
  if (idempotencyKey) headers['I-Twilio-Idempotency-Token'] = idempotencyKey;
  try {
    const r = await request(`${c.base}/2010-04-01/Accounts/${encodeURIComponent(c.sid)}/Messages.json`,
      { method: 'POST', headers, body: params.toString(), idempotent: !!idempotencyKey });
    return { sid: r.json && r.json.sid, status: r.json && r.json.status };
  } catch (e) {
    throw new Error('Twilio: ' + ((e.body && e.body.message) || e.message));
  }
}

/* Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted key+value pairs)) */
function verifySignature(url, params, signature) {
  const { token } = cfg();
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const mac = Buffer.from(crypto.createHmac('sha1', token).update(data).digest('base64'));
  const sig = Buffer.from(String(signature));
  return mac.length === sig.length && crypto.timingSafeEqual(mac, sig);
}

module.exports = { configured, sendSms, verifySignature, normalizePhone };
